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
to drop to single-digit frame rates, and record the measurement here.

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
corpus/                test documents, see below; corpus/gpu/ holds solid-fill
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

## Commands

```sh
node tools/render.mjs in.svg out.png --scale=2 --background=white [--json]
node tools/batch.mjs corpus/inkscape out/corpus 1
node tools/parity.mjs --dir=corpus/user --width=800   # picks Inkscape 1.4.2 itself
node tools/sheet.mjs out/parity out/sheet.png <name> [<name> ...]
node tools/attribute.mjs corpus/user/X.svg out/parity/ref/X.png 800
node tools/parts.mjs corpus/user/X.svg        # addressable parts, with extent
node tools/parts.mjs corpus/user/X.svg --verify
node tools/parts.mjs corpus/user/X.svg --check <part> --at 10,-5 --rotate 20
node tools/3d.mjs --self-test                  # 3D invariants (see below)
node tools/camera-check.mjs                    # bounded FOV/fit/alignment assertion suite
node tools/camera-animation-check.mjs           # multi-camera, camera clips, Play/Lili parity
node tools/attachment-check.mjs                 # attachments, follow lag, demo Play/Lili
node tools/input-check.mjs                      # Lux-Pad actions, movement frames, locked camera rig
node tools/easing-check.mjs                     # timing functions + timeline easing visualization
node tools/camera-shot-check.mjs                # reveal camera shots, preview, Play/Lili transitions
node tools/timeline-event-check.mjs             # timeline events, loop firing, stacked instant lane
node tools/clip-check.mjs                      # crossing planes must flip per pixel
node tools/depth-check.mjs                     # priority-0 depth occlusion, floor/railing/player
node tools/pick-check.mjs                      # rendered-pixel picking, groups, scene names
node tools/extrude-check.mjs                   # vector/face extrusion, history, project round-trip
node tools/project-check.mjs                   # scene save/load/bundle/HTTP round-trip
node tools/svg-image-check.mjs                 # ordinary SVG with embedded raster, both viewers
node tools/home-check.mjs                      # homepage tabs/links, mobile layout, Pages build
node tools/resolution-check.mjs                # view DPR, material/bake/export pixel budgets
node tools/runtime-check.mjs                   # retained WebGL2 runtime: bake once, 60 FPS camera
node tools/gpu-raster-check.mjs                # GPU coverage vs CPU reference on flat probes
node tools/gpu-parity.mjs                      # WebGL2/WebGPU scene parity, bake and frame timing
node tools/renderer-check.mjs                  # scene editor renderer/style modes, auto FPS, GPU picking
node tools/water-drag-check.mjs                # live water surface and animation during camera drags
node tools/editor-perf-check.mjs               # startup deferral, continuous drag rendering, DPR backing
node tools/vector-perf-check.mjs [--hardware]  # retained vector drag: quality, draw count, FPS
node tools/schema-check.mjs                    # scene.json v2, migrations, optional sections
node tools/play-check.mjs                      # deterministic Play, restore, colliders/triggers
node tools/collision-check.mjs                 # pure deterministic collision and loading zone
node tools/anim-check.mjs                      # clips, part tracks, state machines, timeline UI
node tools/material-check.mjs                  # world-space material + CPU/WebGL2 cube parity
node tools/lilis-check.mjs                     # Lili plugin stack + exported project parity
node tools/video-check.mjs                     # deterministic PNG-ZIP, Play parity, WebM/MP4
node tools/world-check.mjs                     # HDRI, world lights, emitters, graph composites
node tools/voxel-light-check.mjs               # block emission table, BFS light, mesher flags
node tools/voxel-render-check.mjs              # voxel lenses, transparent packs, cauldron/pane models, flight controls
node tools/raytrace-check.mjs                  # packed raytrace volume + DDA reference
node tools/shader-pack-check.mjs               # upload/persist addon pack, voxel lighting/raytracing
node tools/voxel-check.mjs                     # voxel import, mesh, pick, collision, parity
node tools/voxel-edit-check.mjs               # Voxel Studio: shapes, slabs, slopes, brushes, undo
node tools/demo-check.mjs                      # /demo and /play startup paths, slice gameplay
node tools/video-encode.mjs clip.zip out.webm --fps=30  # external ffmpeg encode fallback
npm run build:graph                           # rebuild the committed Rete bundle
node tools/3d.mjs corpus/user/X.svg --montage  # camera views -> out/3d/
node tools/shot.mjs out/viewer.png            # Chromium screenshot
node tools/shot.mjs out/gizmo.png --app=app/scene.html --gizmo-click=x+  # axis snap
node tools/shot.mjs out/undo.png --app=app/scene.html --edit-position=80,0,0 --undo=1
node tools/shot.mjs out/drop.png --app=app/scene.html --drop-image=out/test-images/drop-test.webp
node tools/shot.mjs out/priority.png --app=app/scene.html --add=3d/grid-plane.svg --move=0,0,300 --priority=1
node tools/shot.mjs out/align.png --app=app/scene.html --add=user/A.svg,user/B.svg \
  --select-many=object1,object2 --object-align=y:center
node tools/shot.mjs out/dist.png --app=app/scene.html --add=user/A.svg,user/B.svg,user/C.svg \
  --select-many=object1,object2,object3 --object-distribute=x:center
node tools/shot.mjs out/anchor.png --app=app/scene.html --add=user/A.svg,user/B.svg \
  --select-many=object1,object2 --object-anchor=x:min-to-max
node tools/shot.mjs out/export-dialog.png --app=app/scene.html --export-open \
  --export-size=1920x1080 --export-format=png
node tools/shot.mjs out/run.png --app=app/scene.html --export-file=out/export.png \
  --export-size=3840x2160 --export-source=orbit --export-format=png --export-background=transparent
node tools/shot.mjs out/fit.png --app=app/scene.html --add=user/A.svg,user/B.svg \
  --select-many=object1,object2 --select-camera-keep --fit-camera=aim --fit-margin=10 \
  --camera-view-after
node tools/shot.mjs out/face.png --app=app/scene.html --face=xyz --face-mode=camera
node tools/shot.mjs out/snap.png --app=app/scene.html --modal=r --axis=z --modal-drag=103,0 --modal-ctrl
node tools/shot.mjs out/editor3d.png --app=app/3d.html \
  --select=rect2,rect4 --depth=40 --tiltx=-14 --tilty=6 --yaw=-24 --pitch=16
node tools/shot.mjs out/scene.png --app=app/scene.html \
  --add=3d/g1-tilted-plane.svg --home
node tools/shot.mjs out/scene-camera.png --app=app/scene.html \
  --add=3d/g1-tilted-plane.svg --home --select-camera --frame-camera --camera-view
npm run serve                                 # port 4173; frees it, then opens the site homepage
node tools/serve.mjs 4173 --no-open           # fixed port, headless (--no-kill to refuse)
```

## Non-negotiables, learned the hard way

Each of these was a real bug. Do not reintroduce them.

1. **`bounds` is `[minX, minY, maxX, maxY]`**, never `[x, y, w, h]`. Derive the
   extent. This single mistake stretched every `objectBoundingBox` paint by the
   bbox origin and cost the largest parity gap we ever had.
2. **`clip-path`, `mask`, `filter` arrive as XML attributes *or* inside
   `style=`**, depending on Inkscape version and how they were set. Read the
   resolved style first, then the attribute. Style-only dropped all 8 clips in
   a real artwork.
3. **A layer must be created for any of**: alpha < 1, clip, mask, filter,
   non-normal blend. Omitting one from the gate silently bypasses the effect.
   Both the filter and the blend mode were lost this way.
4. **Groups have no bounds of their own.** `objectBoundingBox` units on a group
   need `localContentBounds()` (union of descendant geometry, inverted back into
   the group's space). The 1x1 default stamped a rectangle through an artwork.
5. **Do not allocate full-canvas layers for effects that are not executed.**
   218 filtered groups meant 218 canvas-sized buffers.
6. **Collapse single-child layer chains**, but never merge away a layer whose
   distinguishing property is clip, mask or filter. Nested opacity reached 220
   levels and 2.7 GB before this.
7. **Marker artwork may itself carry markers.** Depth alone does not bound it;
   each level fans out by vertex count. There is an instance budget.
8. **Flattening tolerance is relative.** `0.1/scale` with a huge transform
   explodes into millions of points. Bound refinement against chord length.
9. **Cairo parameterises radial gradients as interpolated circles**
   (radius 0 at the focal point), not as ray/circle intersection.
10. **`gradientTransform` composes spec-literally** (`units ∘ gradientTransform`):
    the probe suite is 1.0000 that way. OBB + `rotate` is the one known
    regression (0.9323 → 0.8219 relative to the other order) and is unresolved.
11. **Inkscape 1.2.2 had a bug** rendering `clipPathUnits="objectBoundingBox"`
    (it produced empty output). 1.4.2 agrees with us exactly. Do not "fix" our
    side to match 1.2.2 output.
12. **Delete parity outputs before measuring.** A stale image was silently
    reused across several runs and invalidated a batch of conclusions.
13. **`attribute.mjs` counts a pixel only when alpha > 0.5.** Soft, blurred
    content falls below that and is under-reported. Lower the threshold before
    trusting its ranking.
14. **A clip child's subpath list must survive compilation.** Collapsing a
    multi-contour `clipPath` child into one subpath adds closing chords between
    contours, which fills the gap between them. This was the whole of the
    upper-leg stripes leak (artwork >48 from 5.64 % to 0.14 %). `geometryOf`
    returns `subpaths` for this reason.
15. **Isolation harnesses must be verified non-empty.** `tools/extract.mjs` was
    writing documents with no content, so every isolated comparison scored a
    perfect 0 while the construct was untested. `tools/isolate.mjs` keeps the
    ancestor spine and all defs; check the reported byte count and chain.
16. **`segmentsToPath` must emit a moveto before the first drawing command** for
    every segment kind, not just lines. A path starting with `C`/`Q`/`L` is
    invalid SVG and consumers assume a current point at the origin.
17. **Blur is the whole cost of a filtered document.** A naive kernel over the
    full canvas spent 9.4 s of 10 s on the artwork. Restricting to the content
    box and to the reach of each row/column's non-empty runs made it 2.1 s with
    byte-identical output. A running sum is *not* applicable: it only slides a
    fixed kernel correctly for a box, not for a Gaussian.
18. **Coverage is sampled at `ROW_SAMPLES` heights per pixel, not at the two
    row boundaries.** Averaging the span width at y=row and y=row+1 is exact
    for a straight edge but calls the first row of a shape fully covered and
    leaves a stepped ramp on diagonals. Four interior samples fixed it and
    lifted the corpus mean from 0.8979 to 0.9194 (tiger 0.981 → 0.996), for
    about 18 % more fill time. Eight and sixteen samples measured no better.
19. **A closed subpath's stroke ring must include the offsets of the closing
    segment.** Walking the left offsets and then the reversed right offsets
    joins the last vertex's two sides with radial seams, so the segment from
    the last point back to the first is not stroked at all. Concatenating
    `left` with `reversed(right)` did exactly that: the top of the DeepSand
    shackle and one whole side of a stroked triangle vanished. The ring now
    runs left offsets forward (including the closing edge), seams across, and
    comes back round the right offsets — probe `s1-stroke-closed-edge` is
    0.9999 that way and 0.8927 without it.
20. **Pattern tiles compose three spaces, and the element transform belongs to
    exactly one of them.** `paint.matrix` is tile-local → device;
    `paint.contentMatrix` is content → tile-local. Multiplying `toPixels` onto
    a content matrix that was already in device space scaled the DeepSand
    stripes by the device scale and pushed them out of their own texture, and
    a pattern in objectBoundingBox units painted nothing at all. Tile size is
    `tileWidth ×` the scale of `paint.matrix`, never of the content matrix.
21. **Sample pattern tiles and rasters bilinearly, in premultiplied alpha.**
    Point sampling quantised every stripe edge to the tile's pixel grid
    (0.4 px and 64 levels off on the logo, >48 0.33 % → 0.00 %), and
    interpolating straight-alpha colour where alpha is zero bled white into
    the logo's soft corners. `drawImage` also has to clip to the image's
    viewport rect, because `preserveAspectRatio="... slice"` scales past it.
22. **A camera is a pair of functions, not a matrix.** `projectView` and
    `rayFromScreen` per lens; a 4x4 can express perspective and orthographic and
    nothing else, so fisheye (or any later lens) would otherwise become a
    special case threaded through projection, paint and hit-testing. Everything
    goes through the pair: 0.54 px of edge bow on the full 360 lens is a
    measured consequence, not a guess.
23. **Projected geometry needs chord subdivision, and paint needs unprojection.**
    A straight edge is a curve on a fisheye screen, so chords are split until
    the projected midpoint is within 0.05 px of the chord (`project.js`).
    Fill, stroke, gradient, pattern and image sampling all map the pixel back
    onto the part's plane first (`planeUnprojector`), which is what keeps a
    gradient glued to a tilted plane: worst 1.5 levels of 255 across a 42 degree
    tilt, and linear in object space.
24. **A ray's point and direction transform differently.** Adding the inverse
    translation to a direction put every sample at object (x + width,
    y + height): the paint looked moved, on every part. `point()` and
    `vector()` are separate helpers in `planeUnprojector` for this reason.
25. **A pattern tile is 2D and must never be compiled through a camera.** The
    tile is rasterised in its own pixel space and then sampled onto the
    projected plane; compiling its content with the camera applied dropped the
    whole stripe field on the logo (17 % of pixels). `compilePatternContent`
    clears `camera` for exactly this reason.
26. **In 3D, image matrices are element-local, not chain-local.** The projector
    walks the world matrix, which already carries the ancestors; using the
    full-chain `map`/`rectMatrix` applied the chain twice and shifted the image
    by the artwork's own offset (17 % of the logo's pixels). The tree stores
    `mapLocal`/`rectLocal` for the 3D path and keeps the full ones for 2D.
27. **Every scene node must store the true parent-to-node factor.** A part
    transform is inserted between a node and its parent, so `local` has to be
    exactly the factor that turns `parent.matrix` into `node.matrix`; anything
    else makes animation drift or jump. Most builders get it right by
    construction, but `<use>` expansions, nested-`<svg>` viewBox mapping and
    text line layout fold offsets in that no element transform accounts for.
    `fixLocals()` in `document.js` repairs those once at build time, and
    `tools/parts.mjs --verify` asserts recomposition reproduces every matrix
    bit-for-bit (0 inexact across all 40+ corpus documents; before the repair
    `filters.svg` had 218).
28. **Sort 3D draws by the node's plane distance, never by its centroid depth.**
    A flat artwork at an angle puts every shape on the same plane at different
    centroid depths, so mean depth paints a background plate over a badge near
    its edge and the whole document reorders when the camera orbits.
    `planeDepth` gives every coplanar node the same value, which keeps document
    order for ties; only a placed part gets a different plane. The two-card
    check in `tools/3d.mjs --self-test` covers both in-front and behind.
29. **An editor's selection has to span document siblings, and a multi-selection
    needs one pivot.** The DeepSand shackle, body and stripes look nested but are
    siblings in the SVG, so lifting the body alone leaves the other two behind.
    Shift-click multi-selection spans them, and the scene editor now has
    explicit groups in the outliner; the selected parts must rotate about the
    union centre, not each about its own centre, or the shackle and body
    visibly separate.
    `sharedPivot` stores that hinge with the transform so changing the selection
    later does not shift an already-placed part.
30. **Framing is not a per-frame fit.** Re-fitting the camera to the page on
    every orbit step makes the artwork grow and shrink as the projected page
    area changes, and the fit's iterative correction can oscillate. Compute
    framing on load, resize, lens change and "Fit"; orbit and zoom at that fixed
    distance. A drag must not quietly become a dolly.
31. **Preview overlays must use the same scale as the preview bitmap.** During
    a drag the scene renders at 0.62x and the bitmap is drawn up to the canvas,
    but the grid and page outline were still projected with the 0.62x camera in
    raw pixels, so they slid away from the artwork until the next full-res
    frame. Scale every projected overlay by `canvas.width / render.width`.
32. **A modal transform starts from a stored matrix, not from the last frame.**
    `G`/`R`/`S` keep `startMatrix` and rebuild from it on every mouse move;
    applying a delta to the live matrix accumulates rounding and makes cancel
    impossible. Axis locking is just the same rebuild with a constrained delta.
33. **The scene camera is an object, not the viewport.** Camera view is
    `inverse(camera.matrix)` plus the camera's own FOV and resolution; the
    viewport orbit camera must not leak into it. Moving the camera object while
    looking through it is expected to change the view.
34. **A guide line longer than the camera distance must be clipped, not
    discarded.** `strokeWorldLine` originally skipped a segment if either
    endpoint projected behind the near plane. Once the grid was extended to read
    as infinite, nearly every line had one endpoint behind the camera and the
    grid disappeared. Clip the segment to `z = near` in view space, then project.
35. **Do not silently drop a 2D construct when entering 3D.** 3D compilation
    currently refuses clip, mask and filter layers; the scene editor therefore
    bakes any object that uses them through the 2D pipeline first and projects
    that texture. Skulltula rendered as concentric unclipped rings in the scene
    until this fallback existed. The trade-off is fixed raster resolution —
    1280 px on the long side — so keep the vector path for objects without
    those effects.
36. **The world grid and its axes are fixed in world space.** Anchoring the
    three lattice planes to the view target made the planes translate with the
    camera. Expand the *range of generated lines* to cover the viewport, but
    never move the planes or change world grid spacing with the camera. The
    X/Y/Z axis guides also stay at the world origin: panning must move the view
    relative to the origin, not drag the origin along with the view.
37. **Fisheye strength spans rectilinear to 360, not a fixed rim.** Driving FOV
    from the strength slider zoomed the scene. Pinning the rim and changing
    only the bend could never reach the 360 endpoint. The lens uses
    `A_s = A + s(PI - A)`, `k_s = 1/(1-s)` and
    `r_s(theta) = tan(theta/k_s) / tan(A_s/k_s)`: at s=0 it is exactly the
    perspective `tan(theta)/tan(A)`, and the s=1 limit is `theta/PI`, the full
    sphere. Any replacement must preserve those two endpoints and grow the rim
    angle with strength.
38. **A lens that can see behind the camera must not near-clip, discard, or
    depth-sort as if front-only.** Fisheye cameras set `nearClip: false`.
    `project.js` skips the near cut, and the scene compositor includes objects
    with negative view-space z and sorts them by absolute plane distance.
    Without this, a 360 lens rendered an empty frame because every behind
    object was filtered out before compilation.

39. **One field control per lens.** Fisheye already spans field of view through
    its strength, so adding FOV made two sliders that both changed framing.
    Fisheye hides the FOV control and uses a fixed 60 degree perspective
    baseline; Perspective and Orthographic keep FOV. Frame a fisheye by moving
    the camera, not by adding a second field slider.

40. **The axis gizmo is navigation, not a transform.** Its axes are projected
    through the camera rotation, not part of the scene. Clicking one must keep
    the target and distance and change only view orientation; in camera view it
    orbits the camera around the scene centre. Rotating the camera in place
    left it staring into empty space. Top/bottom views need ±Z up: world Y up
    is singular there, and the wrong choice mirrors +X to the left.

41. **An axis snap is an animation, not a new camera state.** A 500 ms tween
    moves both the projection and the gizmo; user input cancels it. The final
    frame must force full resolution because a queued 0.7-quality animation
    frame otherwise wins the pending-quality minimum. Camera snaps use
    quaternion slerp plus a great-circle eye path, not a position lerp, or an
    opposite-axis snap drives through the scene centre.

42. **Y is up, so the floor is XZ at y=0.** The XY plane at z=0 is the artwork
    backdrop and reads as a vertical lattice; it is not the ground. Default to
    `gridFloor: true`, `gridBackdrop: false`, `gridSide: false`. Vertical
    walls read as a cage. The three planes are independent for a future
    explicit toggle. The axes remain visible.

43. **Undo stores logical state, not render trees.** Copy matrices and camera
    fields; keep parsed scene/texture references for deleted objects. Serializing
    documents would make every step large and slow to restore.
44. **Record at command boundaries.** Modal transforms snapshot at start and
    commit on confirm; inspector/add/delete/camera-snap snapshot around the
    mutation. Never push a frame from the render loop, or animation and dragging
    become dozens of undo steps.
45. **Structural undo restores view, transform undo does not.** Add/delete
    re-frames the scene, so undoing it must restore the prior framing. A move or
    rotation must not rewind navigation the user performed afterward.

46. **Decode browser rasters before building the scene.** `buildScene` needs a
    synchronous `decodeImage` hook, so the canvas decode must finish first. A
    synthetic one-image SVG keeps dropped files on the existing image command,
    3D plane projection, clip and paint paths.
47. **`sceneBounds()` returns centre and radius, not min/max.** Auto-placement
    must use `center + radius`; reading `bounds.maxX` put the dropped object at
    NaN and blanked the camera. This is the same `[minX,minY,maxX,maxY]` trap in
    display-list bounds, in a different API.
48. **A multi-file drop is one command.** Decode/insert all files, frame once,
    and push one history entry; otherwise dropping a selection creates one undo
    step per file.

49. **Render priority is a whole-object compositor override.** Sort by priority
    ascending, then depth descending. Higher priority paints later and wins
    regardless of camera distance; equal priorities must keep the old
    far-to-near order. It is not a z-buffer and must not bypass clipping.

50. **Ctrl snapping is computed from the modal start, not accumulated.** Move
    snaps to 1 unit, rotate to 5 degrees and scale to 0.1. Apply the snap to the
    delta/factor before composing the matrix; otherwise the object drifts over
    repeated pointer moves and releasing Ctrl leaves a residue.

51. **`selected` is the primary, `selectedIds` is the selection.** Keep both in
    sync in selection, restore, deletion and picking. A single-selection
    operation may use the primary, but alignment must use the ordered array;
    otherwise only the last-clicked object moves.
52. **Capture alignment target bounds before moving anything.** Align against a
    union computed once, and translate whole objects with premultiplied world
    translations. Recomputing the union per object makes the selection chase
    itself.
53. **Relative-to-last leaves the primary fixed.** For selection-relative align
    the union includes every object; for origin alignment the target is exactly
    zero. Those three modes are not the same reference.
54. **Rearrange is render priority.** Bring front/back must change
    `renderPriority`, not world Z or view distance; painter order and depth are
    separate concepts in this renderer.
55. **Multi-object modal transforms share one pivot.** Store a start matrix per
    selected object and compose every matrix from the same group transform;
    using the primary's start matrix for siblings makes them drift at different
    rates.

56. **Axis guides cross at the world origin and fade at finite ends.** They were
    once finite world segments, then target-centred infinite lines with screen
    offsets to separate X and Z. Target-centring made the axes follow every pan,
    and the offsets made the three lines miss each other at the origin. Keep all
    three guides through `[0,0,0]` with no lateral offset, and mark the origin
    with a small crosshair. Give each half a finite span
    `min(gridExtent, 0.62 * eyeToOrigin)` so both endpoints stay in front of the
    near plane, then fade alpha from full at the origin to zero at the endpoint.
    Blender does the same thing: `overlay_grid_vert.glsl` clamps axis lines to
    the grid clip rectangle, and `overlay_grid_frag.glsl` applies
    `alpha *= 1 - min(1, length(coord))` before drawing. Infinite axes reaching
    the viewport edge read as lines flying off to infinity, especially at low
    pitch.

57. **Alignment rows need both anchor-edge buttons.** Inkscape's five-button
    row is max-to-min anchor flush, start, center, end, min-to-max anchor flush,
    not three buttons. The anchor is the last-selected/primary object; omit it
    from the moved set, otherwise the flush operation shifts the target too.

58. **Export renders fresh at the output resolution.** Never resize the main
    canvas or upscale a viewport screenshot. Build the active camera with the
    export width/height, render each object through `renderFrame`, and composite
    into a detached canvas. Before rasterising, export raises the active
    material texture and every baked clip/mask/filter texture to the projected
    output size (never below the current view texture), then restores the view
    bake. Default export size is the viewport backing size for orbit and camera
    resolution x capped DPR for the camera object. A 3840x2160 orbit PNG of the
    logo takes under a second this way; a water scene is slower because its
    texture is regenerated at export size.
59. **Export and the viewport share the same scene order.** Use
    `sceneEntriesForCamera` for both, so render priority, depth culling and
    360-lens handling cannot drift between preview and file.
60. **An exported render is not a screenshot.** Exclude grid, axes, page
    outlines, camera icon, selection, modal HUD and the gizmo. A transparent
    orbit export is the artwork on alpha, not the viewport background with
    guides baked in. JPEG has no alpha, so transparent falls back to white.

61. **Camera fit works in the camera's own resolution.** Fit perspective from
    the camera-resolution aspect and AABB corners, not from screen pixels;
    changing later export dimensions must not alter the stored FOV. Ortho sets
    `orthoHeight`. A fisheye is framed by distance: its strength widens the
    field and its hidden baseline is not a zoom, so a field-only fit left the
    selection at 60 % of the requested crop. `Aim & fit` dollies along the
    current forward axis and keeps the authored strength and baseline; the
    field step is skipped in that mode because narrowing the baseline moved the
    projected bounds and started a centre/scale feedback loop.
62. **Blank fit distance means no translation, except a fisheye Aim.** Without
    a distance, Fit leaves the camera matrix untouched and Aim only rotates in
    place for perspective and orthographic. A fisheye Aim also solves distance
    because it has no zoom control; an explicit distance still pins it.
    An explicit fit distance is measured from the selection centre along the
    existing ray. Aim re-centers the projected selection bounds with
    `rayFromScreen`, so an asymmetric 3D group does not sit low or left of
    frame; centring and field fitting must alternate because each changes the
    other.
63. **Camera and object selection can coexist.** Shift/Ctrl-clicking Camera adds
    the camera as the inspector target while preserving `selectedIds`; the fit
    buttons use that array. Camera-primary G/R/S must still transform the camera,
    and Delete must not delete the retained artwork.

64. **Face camera is a display transform, not an authored rotation.** Replace
    only the selected camera-facing angles at render/pick time; mutating
    `object.matrix` loses the authored orientation the moment a toggle is
    cleared and makes partial-axis tracking impossible to reason about.
65. **Tracking mode chooses the camera, export chooses the source.** Active view
    uses whichever camera renders the viewport; Camera mode reads the scene
    camera object's eye even when exporting an orbit view. A full-XYZ object in
    Camera mode therefore stays aimed at the scene camera in an orbit render,
    not at the editor's current orbit eye.
66. **Face axes use the direction to the camera eye, not Euler angles.** Reading
    `decompose(cameraMatrix)` gimbal-locks Y near ±90 and makes Z jump 180 when
    the camera passes behind. Derive yaw from the object-to-eye vector with
    `atan2`, pitch with `asin`, and roll from the camera's projected up vector.
    Keep unselected axes from the authored transform.
67. **A full billboard is a look-at matrix, not three filtered angles.** Aim the
    object front (-Z) at the tracking camera eye, using the camera up as the
    roll reference. This makes camera translation change the face orientation;
    composing three extracted angles would not.
68. **Do not treat camera rotation as camera position.** A face-camera object
    must reorient when the camera moves sideways or vertically, even if its
    rotation is unchanged. The display matrix is available in `measure()` so a
    regression can assert that translation changes the tracked orientation.
69. **Never project near-plane-clipped axis endpoints directly.** When an axis
    is nearly end-on, the clipped endpoint sits micrometres in front of the
    camera and projects to millions of pixels; the canvas then drops the whole
    path, which reads as an axis randomly disappearing. Find the projected line
    direction from a point on the far side and clip that infinite screen line to
    the viewport rectangle.
70. **Axis guides stay visible without painting over objects.** Keep them below
    the artwork and selection so they do not cross the scene, and draw only the
    tiny origin crosshair above the artwork. An edge-on object can still occlude the
    guide lines it covers; that is preferable to axes drawn across the artwork.
    When an axis is end-on, its ring marker belongs to the under-artwork guide
    layer.
71. **Blender fades the grid and axes at their finite extents, not at the
    viewport edge.** In `overlay_grid_frag.glsl` the fade is derived from the
    clipped line coordinate; in a panned Blender view the origin stays put
    while the lattice fills the whole view and only the far side fades. Do not
    use a viewport vignette: it leaves the middle of a long perspective line
    bright all the way to the horizon and freezes when the camera orbits. Choose
    finite endpoints before projection so no near-plane endpoint can explode.
72. **The fade follows the orbit; the lattice does not.** This is the
    distinction the panned Blender screenshot makes obvious. Lattice positions
    are world-anchored, so orbiting must not drag them around, but their opacity
    is a radial fog centred on the nearest point of the floor below the orbit
    camera: full alpha around that point, fading outward. As the orbit moves,
    the floor point moves and the fade moves across a stationary lattice. A
    screen-space vignette fails because it is pinned to the viewport centre; a
    fade along each line's endpoints fails because it moves with the generated
    patch instead of the camera; centring it on the origin fails because full
    alpha then follows the world origin, not the viewer. Multiply the grid by
    the grazing-angle floor fade separately.
73. **Do not fade a grid line with one Canvas linear gradient whose endpoints
    can leave the viewport.** At pitch 55 the projected endpoints were far
    outside the frame and Chrome painted the gradient as nothing at all; the
    lattice vanished while the solid axes stayed. Split each line into twelve
    constant-alpha pieces, then apply the camera-distance profile per piece.
    That is deterministic at every camera angle and still only ~12 strokes per
    line.

74. **Scene objects composite per pixel only where order can change.** Two
    crossing planes have no single "on top" order: one is nearer on each side
    of their intersection line. `compositeEntryCanvases` draws the normal
    painter-order result directly, then finds the screen rectangles where
    non-parallel object planes overlap and runs the ray/plane fragment sort only
    inside those rectangles. Disjoint objects and parallel planes never pay the
    full-canvas pixel cost. `compositeProblemRects` is the gate; `tools/clip-check.mjs`
    still proves the crossing-plane flip.

75. **A project is a scene document plus referenced assets, not embedded
    bytes.** `scene.json` stores manifest IDs and relative `src` paths; the
    directory (FSA/OPFS) or map URL owns the files. Never serialize absolute
    host paths, `File`/`FileSystemHandle` objects, parsed scenes, baked
    textures or material previews. The FSA handle belongs in IndexedDB, not in
    the map, and a web game resolves the same relative refs against its scene
    URL; cross-origin asset hosts must send CORS headers.
    `tools/project-check.mjs` round-trips the format through OPFS, a ZIP bundle
    and HTTP.

76. **Browser SVG loads need an async predecode pass for `<image>` hrefs.**
    `buildScene` is synchronous, and the Node PNG decoder is not available in
    the browser. `app/svg-images.js` scans the parsed document, decodes every
    data URI or CORS URL through `createImageBitmap`/`HTMLImageElement`, and
    returns the synchronous `decodeImage` hook. Without it, a normal exported
    SVG that wraps a traced PNG in `baseProfile="tiny"` builds an empty scene
    in the scene editor and viewers while the command-line renderer looks
    correct. Keep `doc.features` (the construct inventory) separate from
    `doc.diagnostics` (actual failures); otherwise merely containing an image
    is reported as unsupported. `tools/svg-image-check.mjs` covers both browser
    pipelines.

77. **Resolution is derived from target pixels, never a fixed constant.**
    Fixed 256 px graph textures, 1280 px bakes, 4096 px source caps and 4x
    viewer ceilings were all independently arbitrary. The shared policy in
    `engine/src/resolution.js` derives view backing size, raster budgets,
    material texture size and bake size from the actual output. Static views
    settle at full DPR; only animated water may back off, and only from measured
    frame cost. Export may spend more time but must not shrink a texture below
    what the viewport already has. `tools/resolution-check.mjs` records the
    endpoints.

78. **A render cache key must include every lens parameter that changes the
    projection.** The object raster cache was keyed by the view matrix, size and
    object transforms. FOV, fisheye warp and orthographic scale do not appear in
    the view matrix, so moving the FOV slider or pressing Fit updated the camera
    and the selection overlay while the artwork stayed at the previous size.
    This was the "FOV slider sometimes does nothing" bug. Key by lens type,
    FOV, warp and ortho scale as well as the matrix.

79. **One FOV domain, and camera settings follow the active view.** The orbit
    and scene cameras, both sliders, modal scale and the fit solver all use
    `FOV_MIN`/`FOV_MAX` (5..170). A 20..180 slider could not even represent a
    fitted 5 degree camera, so its handle snapped to 20 without changing the
    view. The toolbar camera-settings icon sits beside Orbit/Camera, targets that
    active view, and hides the inspector's duplicate FOV/strength rows while
    open. Camera-view wheel is not a FOV control; see 82.

80. **The camera is a scene item for alignment and distribution.** It
    contributes a zero-size world box at its eye. Multi-selection must count it,
    `Relative to: Last selected` must accept it as the fixed anchor, and
    Distribute must order it with the objects. Before this, selecting Camera
    plus objects left the camera out of the count, out of the motion, and made
    the Last selected anchor a null dereference. Rearrange and overlap packing
    stay artwork-only.

81. **Frame camera and fisheye framing are distance problems.** Fisheye strength
    is not a field-of-view control, so the old `radius / tan(fov/2)` formula
    left a fisheye scene as a small dot inside the disc. Frame camera starts
    far away and dollies forward to the closest fitting distance. The same rule
    applies to Aim & fit: preserve the strength and baseline and solve distance.

82. **Camera-view wheel is a dolly, not a lens edit, and it must redraw every
    cached object.** The old handler divided the camera FOV. That resized the
    frustum in the orbit view, invalidated the water material texture, and,
    before the lens key entered the render cache, left static artwork frozen
    while the dynamic water top kept changing. The wheel now moves the eye
    along its own forward axis by the distance that produces the same apparent
    scale change, leaves FOV and frustum shape untouched, and commits one
    history entry per wheel burst. Shift-wheel is the translation variant: it
    moves the camera and its orbit target forward/back along the camera
    direction instead of scaling; wheel-up (`deltaY < 0`) moves backwards, the
    reversed convention requested by the operator. A real wheel-event assertion checks the
    artwork extent grows, the FOV stays fixed, and undo advances; a separate
    assertion checks Shift-wheel changes the eye without changing FOV.

83. **Picking is per rendered pixel, not per bounding rectangle.** The old
    picker asked which object's plane bounds contained the click and trusted one
    plane depth per object. It selected the logo through a transparent corner,
    struggled with the water cube's generated face canvases, and could not order
    intersecting objects. The renderer now keeps the per-entry raster it just
    composited (`state.last.entries`); a click samples the entry alpha at that
    pixel and orders hits by `(renderPriority, ray distance)`, matching the
    compositor. A click on a transparent pixel therefore passes to what is
    actually visible behind it.

84. **Click-through transparency is a setting, not a special case in the
    picker.** It defaults on and is stored in localStorage. With it off, the
    legacy rectangular plane hit is used so clicking a transparent part still
    selects the front rectangle. `tools/pick-check.mjs` covers both modes, the
    water cube, depth vs render priority, and hidden groups.

85. **Visibility is a render AND interaction gate.** `objectVisible()` combines
    the object's own `visible` flag with every ancestor group's flag. Hidden
    items must be excluded from `sceneEntriesForCamera`, page/selection
    outlines, `sceneBounds`/framing, and both picking paths, while staying
    visible in the outliner. Clicking a group row selects all visible
    descendants.

86. **Scene groups and the scene name are document data.** `groups` live at the
    top level of `scene.json`; each object stores `visible` and `group`. Group
    toggles and per-item eyes are one undo step and serialize with the scene.
    `name` is in the same document and drives the sanitized export filename, so
    the file a game loads and the file the editor downloads agree.

87. **Gizmo hit testing must follow what is painted on top.** When an axis is
    end-on, its + and - balls coincide. The old tie rule always preferred the
    positive sign, so clicking the visible hollow ball could jump to the
    opposite view. Endpoints paint farthest-first and nearest-last, the normal
    painter's order; each arm is drawn immediately before its own ball in that
    same order, so a far ball cannot cover a near arm while a near arm still
    covers a far ball. The nearest ball must be the one whose filled centre is
    visible. Hit testing considers every ball whose drawn circle covers the
    pointer and chooses the last-painted (smallest view z) one; centre distance
    is only a fallback. A click on a filled ball at the edge of an overlapping
    hollow ball therefore keeps that filled side rather than flipping to the
    hidden opposite. The camera orbit tween also interpolates the eye direction,
    not the camera's forward vector, so it cannot swing through the scene.
    `tools/camera-check.mjs` clicks all six orbit ends, X/Y camera ends, both
    end-on Z balls, and an overlapping pair closer to the hidden centre.

88. **Shift-click in the scene list is a range, not an item toggle.** The
    anchor is the last plain/range selection; Shift-click selects every row
    between anchor and target. A group row contributes all visible descendants
    even when collapsed, and the camera row participates. `cameraInSelection`
    is separate from the primary `state.selected`, so a camera-to-group range
    can keep the camera highlighted while a group child is primary. Ctrl/Cmd
    keeps the older toggle behaviour.

89. **"Move selection as group" and "preserve group positioning" are separate
    modes.** The first computes one union delta for the whole moving selection
    and applies it to every entry; Relative to: Last selected excludes the
    primary anchor, so the rest of a selection can be positioned against
    something inside it. The second groups selected children by their top-level
    outliner group: each group contributes one union box and moves as a unit
    next to ungrouped objects, preserving its nested layout. If the primary
    anchor is in a group, that top-level group is the fixed anchor. Without
    either mode the existing per-item alignment still stacks every item on the
    target edge.

90. **Groups nest, and their outliner geometry says so.** A group has an
    optional `parentId`; object membership is its immediate `groupId`.
    `groupMembers` walks descendants, visibility walks the ancestor chain, and
    ungrouping promotes objects one level. The group row puts a 24 px animated
    chevron immediately after the label, keeps the item count on the right edge,
    aligns its label with object labels at the same depth, and indents each
    nested level by 14 px. The child block is a grid wrapper whose
    `grid-template-rows` animates between 1fr and 0fr. Double-clicking a group
    or object label replaces the row hit area with an input of exactly the same
    width and height; Enter commits and Escape cancels.
    Object names join the undo key and serialize with the document. Item and
    group rows are draggable: object drops assign `groupId`, group drops assign
    `parentId`, root drops clear it, and a group cannot be dropped into itself
    or a descendant. Grouping a subset of a group
    creates a child group; grouping across groups finds the deepest
    common ancestor. Nested `parentId` values are cycle-checked on load.

91. **Outliner order is explicit and drag/drop is positional.** Every group and
    object has an `order` within its parent (`parentId`/`groupId`); the outliner
    sorts each parent's groups and objects together by that number. The display
    list remains independent, so outliner order is not render z-order.

    Dragging carries the whole `selectedIds` set when the source object is
    selected, or the one group row. The hovered row's upper half targets
    `{parentId, index}` before it; the lower half targets after it. On a group
    header the lower half targets first child of that group. `showDropIndicator`
    draws the curved bracket at `depth * 14 + 26` px, so nesting visibly offsets
    the insertion line. A drop removes the carried nodes from every source
    parent, inserts them at the target index, renumbers each affected parent,
    expands the target group, prunes empty source groups and records one history
    entry. `canDropListPayload` rejects a group dropped onto itself or any
    descendant. The API mirrors it with `moveSelectionToGroup(id)` and
    `moveGroup(id, parentId)`.

92. **A pinned camera card is a live camera target, not a screenshot.** Its
    Fit button and Crop/Aim toggles read that card's Distance/Margin controls
    and act on `selectedIds` while `state.selected` remains an object. The Aim
    toggle makes the single Fit button aim as well; it is not a second button. The active
    inspector's fit controls may stay hidden; pinned cards update before any
    `inspectorDismissed`/no-selection early return. `cameraCard` is the only
    additional condition needed to bypass `cameraSelected()`.

93. **Crop aspect is a camera setting and only ever trims.** `cropAspect`
    projects the selection, sets the resolution aspect to its pixel aspect,
    keeps the limiting axis and shrinks the other (clamped 16..4096), then fits
    the field at that aspect. This equalises the requested margin on both axes.
    It never enlarges or changes the authored aspect when off. Fisheye skips the
    crop; its radial projection made iterative crop/dolly correction unstable,
    so its fit remains distance-driven.

94. **A collapsed sidebar must leave its toggle visible, not hide with the
    panel.** The 292 px aside clips its content and animates width/flex-basis;
    the toggle is a fixed sibling so it can move from `left: 252px` to
    `left: 8px` while the menu disappears. The canvas `ResizeObserver` must
    wait until the width transition settles (160 ms debounce). Resizing every
    frame cleared the bitmap and showed a black flash; resizing only at the end
    leaves the old bitmap stretched for the 240 ms transition, then the final
    frame is crisp.

95. **The compositor must not pay per-pixel for scenes that cannot cross.**
    `drawEntriesDirectly` handles painter-order cases; `compositeProblemRects`
    collects only overlapping different-object pairs with non-parallel planes.
    The per-pixel loop runs inside those rectangles, not the whole canvas. The
    old full-canvas ray/plane loop was 50-90 ms for two objects; the direct path
    is ~1 ms.

96. **Never read a graph surface back just to average a colour.** `sampleCanvasColor`
    copied a 1024×1024 WebGL canvas to 2D once a second and cost hundreds of ms
    under software rendering. The water shader now passes its `waterColor` in
    the preview payload, and the app derives the side sample from it. No live
    WebGL readback is used for side colour.

97. **The live water surface is resolution-adaptive, not disabled.** The
    displaced top starts at 512 px internally (max 1024, min 256) and its
    internal size follows the current render quality, so a 0.35 preview does not
    request a 512 px mesh. Slow full-quality redraws lower the mesh resolution;
    fast frames raise it again. A shader compile or material upload gets a 1.2 s
    grace, and water quality gets a 1.5 s startup grace, so a cold frame does not
    pin the session to flat/low quality. Do not replace a live surface with a
    cached flat top merely because the camera is moving. CPU mode is the only
    flat-top path; export always renders the displaced mesh.

98. **Preview quality starts at full and backs off only against the frame
    budget.** Orbit/camera drags used to render at 0.15 scale unconditionally,
    which made a live water cube look flat even on a machine holding 60 FPS.
    Drags now start at quality 1, measure render + paint, step down only when the
    budget cannot hold, and always request a full render on release. Water
    material ticks run at ~6.7 Hz (4 Hz during camera interaction) and use the
    drag quality while dragging. A slow
    startup must not leave `waterQuality` at its old preview value: it now
    recovers when frames are cheap.

99. **Pinned camera property inputs must write back to the camera.** Cloning the
    inspector removes element IDs, so `applyInspector()` cannot see pinned
    fields. `bindPinnedCameraControls` binds the `data-pinned-id` Position,
    Rotation, FOV, resolution and Lens controls and composes the camera matrix.
    The Lens select was previously display-only, which made the camera type look
    broken whenever the inspector was pinned.

100. **Changing a lens type must not reframe the scene.** `setLens` changes
     `camera.lens` (and the lens FOV baseline), then redraws. It must not call
     `frameCamera()` or `fitScene()`: the first silently rewrote the scene
     camera's position/rotation, and the latter changed the orbit target and
     distance. Home / Frame camera stay explicit. Camera-check compares the
     camera matrix bit-for-bit across Ortho/Perspective switches.

101. **Camera view must support the same pointer navigation as orbit view, but
     applied to the scene camera.** A plain drag orbits the camera around
     `state.view.target` (position and rotation both change); Shift-drag or
     middle-drag translates the camera and target together (position only);
     wheel remains a forward dolly; Shift-wheel translates forward/back along
     the camera axis. The old handler returned immediately in Camera view, so
     the viewport looked frozen. Camera-view drags record one history entry at
     release and update the pinned/active inspector.

102. **The runtime frame loop must not touch vector data.** `runtime/runtime.js`
     bakes SVG once at load, uploads textures, and draws retained quads. Camera
     movement only changes uniforms. Any future runtime feature that reparses
     SVG, calls `renderFrame`, reads the WebGL surface, or allocates per-frame
     canvases has moved the CPU cost back into the game loop and is not
     acceptable.

103. **A perspective vertex shader must keep the divide in `w`.** Dividing
     `view.xy` by `view.z` and emitting `vec4(ndc, depth, 1.0)` makes varyings
     affine per triangle, so straight texture lines kink at the quad diagonal
     when the plane is tilted. Emit `vec4(view.x * scale, view.y * scale,
     depth * view.z, view.z)` instead. Runtime-check's single-line probe
     measures 29.18 px of deviation with the old form and under 2.5 px with the
     perspective-correct form.

104. **WebGPU needs a secure context, and headless SwiftShader needs the Vulkan
     path for canvas presentation.** `navigator.gpu` is undefined on
     `http://viewer.local`. Compute and texture readback work with only
     `--enable-unsafe-webgpu`, but the first canvas present destroys the device
     unless Chromium is also launched with `--enable-features=Vulkan
     --use-vulkan=swiftshader --use-angle=vulkan`. That Vulkan path does not
     expose WebGL2 in this build, so the parity harness runs each backend in its
     own browser process.

105. **A runtime-sized array cannot live in a uniform buffer.** `var<uniform>
     pathUniforms: array<PathUniforms>` fails WGSL validation with "must have a
     fixed footprint". Use a read-only storage buffer for a count-sized array,
     matching ProGPU's `PathUniforms` storage buffer, or give the uniform array
     a fixed length.

106. **WGSL reserved words reject shader compilation, and the failure is not a
     thrown JS exception.** `layout` and `target` are reserved; rename fields
     (`geometry`, `destinationBuffer`). `createShaderModule` and pipeline
     creation only surface the error through a validation error scope, so the
     probe harness pushes and pops one and reports the message.

107. **A reused coverage buffer needs every band to write its rows.** A fill's
     control bounds can sit above the flattened curve's real apex (cubic control
     points), and skipping empty bands leaves the previous fill's coverage in
     the reused buffer. The composite pass reads the whole fill rectangle, so
     the next fill paints that stale coverage as horizontal stripes. Keep empty
     bands with zero segments and dispatch them, or clear the buffer per fill.

108. **`renderFrame` returns `image.width`/`image.height`, not
     `texWidth`/`texHeight`.** The WebGL2 upload read `raster.texWidth` and
     passed `undefined` to `texImage2D`, producing a black texture while the
     frame loop still reported three draws. Accept either shape
     (`raster.texWidth ?? raster.width`) when handing a CPU bake to the
     uploader.

109. **The WebGPU vector path is a per-asset bake, not a per-frame path.** Solid
     fills are flattened once with the same 0.12 tolerance as `cpu.js`, uploaded
     as banded `PathRecord`/`Segment` storage buffers, and rasterized by a
     compute pass. Anything else (gradients, patterns, images, blend/effect
     layers, camera paints) falls back for the whole asset through the CPU
     reference and is reported in `fallbackReasons`; do not drop a construct
     silently. WebGL2 stays the default: on this SwiftShader host the 1024 px
     flat scene bakes in ~757 ms against ~47 ms for the CPU path and runs at
     ~33 FPS against ~58 FPS. The harness records those numbers; the default
     changes only when a real GPU beats them.

110. **Four X samples per segment are part of the coverage design.** ProGPU's
     `WindingRow` vector lanes were 2-3x faster than four scalar sample loops on
     the same probes. Keep the vec4 lane form, keep the per-band segment lists,
     and keep band height 16 (flat-multi 640x480: 199 ms, circle 512: 292 ms).
     `sampleGrid` is 4 by default; 8 is available for a quality pass.

111. **Scene-editor renderer mode is a backend choice, not a scene style.** Auto
     warms each mode before timing, compares median frame time, and uses a
     margin (5% for renderer, 10% for style) so cold caches and measurement
     order do not decide. Style Auto skips measurement when the scene has no
     material/cube because Editor and Rendered are identical there. Headless
     screenshot/regression harnesses default to WebGL2/Editor when no preference
     is stored; the interactive app defaults to Auto. `tools/renderer-check.mjs`
     sets Auto explicitly and drives the real settings selects.

112. **Do not `drawImage` a WebGPU canvas into the 2D canvas to preserve
     layering.** That copy read the WebGPU surface back on every frame and cost
     ~300 ms/frame under SwiftShader. Use stacked canvases: `#view` for
     background and grid, `#water-view` for the transparent displaced-water
     surface, `#gl-view` for the retained WebGL2 vector scene, `#gpu-view` for
     the WebGPU scene, and `#overlay-view` for selection, camera icon, origin
     marker and gizmo. Pointer events stay on the underlay; the GPU/water layers
     are `pointer-events: none`.

113. **Every retained quad that samples a baked SVG needs the V flip.** The CPU
     reference maps y-down user-space geometry through `artworkPlacement`, and
     `renderFrame` writes top-down RGBA which `texImage2D` uploads unflipped;
     the retained quad's UVs therefore display the texture vertically inverted
     unless `flipY` is on. The editor already passed it, while the runtime and
     Lili renderer left it off — invisible on symmetric art and horizontal
     probes, and masked in `lilis-check` until the floor-order fix made the
     asymmetric prop visible (the Lili frame showed it upside down). Passing
     `flipY: true` in `runtime/runtime.js` and `integrations/lilis/renderer.js`
     restored orientation and raised editor/Lili parity from SSIM 0.9790/MAE
     1.21 to 0.9989/0.12. `gpu-parity` and `runtime-check` stay green; WebGPU's
     quad shader has the same frame-uniform flag, so both backends agree.

114. **GPU picking is a click-time ID pass, not a CPU raster cache.** The pick
     fragment discards alpha <= 8/255 and writes the object ID; the host reads
     one pixel back. Dense back-to-back readbacks are not the interaction the
     picker is designed for and made a test grid scan flaky. Probe a few known
     pixels (one hit, one miss) instead.

115. **A GPU fallback frame must hide the GPU canvas.** If WebGPU cannot draw the
     frame (cube, material, fisheye, intersecting planes, or pending resources),
     `renderLegacy()` hides `#gpu-view`; otherwise the last retained scene stays
     composited over the legacy result. A successful GPU frame re-shows it.

116. **Camera drags render on animation frames, not on pointermove.** Demand-only
     `requestRender(0.15)` made the FPS meter follow the pointer event rate: a
     40 Hz mouse read as 40 FPS even when a preview frame took 5 ms. Start a
     preview rAF loop on pointerdown, keep previewing while the pointer is held
     still, and stop it before the release full render. The meter then reports
     the render/display rate instead of the mouse polling rate. No pointermove
     or camera-drag helper may call `requestRender(0.15)`: it fights the
     adaptive drag quality and made the live water cube flat again.

117. **The preview budget includes paint, not just raster.** `renderMs` covered
     compile + raster + composite, so an expensive background gradient, grid,
     upscale or final canvas composite still showed up as a drag-time dip.
     Cache the viewport background by canvas size, use nearest-neighbour
     upscaling while dragging, and adapt preview quality from 1.0 down toward
     0.2 from `renderMs + paintMs`. The water mesh surface also scales with that
     quality, and the release frame is always full resolution.

118. **Startup must not wait for Auto measurement.** Apply a cached or default
     backend/style immediately, defer Auto to an idle callback, and persist the
     measured winner. Do not initialize a WebGPU device for a cube/material
     scene (`unsupportedSceneObjects` rejects it first); do not benchmark CPU
     for a material scene when WebGL2 is available; and derive the live FPS from
     the existing frame ledger instead of rendering 400 ms of forced full-quality
     frames. The default vector scene never mounts Rete; the graph editor and
     water template are built only for the opt-in `?water=1` demo.

119. **Drag performance follows the real frame interval and backing size.**
     Every render request is clamped to `dragQuality` while dragging. The drag
     loop measures the animation-frame interval (not just `renderMs`) and steps
     quality down when the display is not holding ~60 fps. After real movement
     the *legacy* backing store drops to DPR 1 and is restored before the
     release frame; the live water mesh is capped at 384 px during the drag. A
     retained backend draws a handful of textured quads per frame, so it keeps
     the authored DPR-2 backing store and quality 1 while the camera moves.
     Halving its backing store bought no frames and made the artwork soft, which
     is exactly the "vectors must stay sharp while moving" requirement;
     `editor-perf-check` now asserts retained keeps DPR 2 and legacy still drops.
     Measured on this software host: retained SVG drag quality 1, 60 fps;
     legacy extrusion drag settles at 0.2 because its full-quality frame is
     ~350 ms at DPR 2 (see 130).

120. **SwiftShader is the deterministic CI fallback, not the product renderer.**
     The app asks WebGL2 and WebGPU for `high-performance` adapters, and the
     browser uses hardware when it exposes one. `launchGpuBrowser` pins the
     SwiftShader Vulkan path because the GPU checks must be reproducible on
     machines with no GPU; that path has no WebGL2, so it runs one browser per
     backend. Do not treat those timings as hardware performance. Use
     `node tools/gpu-parity.mjs --hardware` for a hardware-first local run;
     `readGpuInfo`/`adapterInfo` report the actual adapter, and the settings
     status appends `software WebGL` or `software GPU` when the browser fell
     back. A real swap is a browser/driver setting (hardware acceleration on),
     not an application constant.

121. **When the displaced water mesh misses the drag budget, use two textured
     triangles, not a flat solid top.** The material raster is copied to a 2D
     canvas at a throttled rate; the drag preview draws the cube top with two
     affine texture triangles, keeping the foam/colour live without a per-frame
     WebGL-to-2D readback. The quad is only a drag preview; the displaced mesh
     returns on release. It is deliberately a geometry approximation, not a
     lower-resolution solid.
122. **The displaced water surface lives in its own transparent WebGL overlay.**
     A top-face entry stays in the 2D compositor only as a transparent ordering
     placeholder; the live mesh is drawn into `#water-view` and composited by the
     browser, so no per-frame WebGL-to-2D readback is needed. The overlay is
     cached between camera/material-version changes, sized to the preview and
     CSS-scaled to the viewport region, with selection on `#overlay-view` above
     it. Export still renders the mesh into its own offscreen canvas.

123. **A vector-only scene gets a retained WebGL2 path too.** `app/scene-gl2.js`
     CPU-bakes each document once and draws one textured quad per object into
     `#gl-view`; `scene-gpu.js` does the same through WebGPU. Auto starts a
     vector-only scene on hardware WebGPU when available, otherwise retained
     WebGL2; CPU is the legacy fallback. Retained frames ignore preview quality,
     so vector edges stay sharp while dragging. Rendering stays on-demand while
     still; only the Continuous rendering setting drives an idle frame loop. The
     CPU textures double as the picking source, sampling the baked alpha at the
     ray/plane UV so transparent logo corners still click through.
124. **Continuous rendering is an explicit setting, not the idle default.**
     `#continuous-render-toggle` is off by default and stored in localStorage.
     When on, a rAF loop requests a full render every frame so the FPS meter
     reflects the draw rate; when off, normal on-demand rendering stops when the
     scene is still. Do not add a permanent idle render loop to make the meter
     look busy.

125. **The mouse-mode strip has fixed geometry and a sliding highlight.** It
     lives at `left: 12px` inside `main`, 12 px from the sidebar; every 32 x 32 px
     button shares one left edge with a 6 px vertical gap. Normal Select is the
     default; the second mode is Edit (pencil) and the third is Extrude, followed
     by two placeholders that only change the pressed state. Both the pencil and
     Extrude icons have their 16 px viewBox centres at exactly `(8, 8)`. A
     separate indicator box glides between buttons over 180 ms.

126. **Extrusion is a set of textured end faces plus edge-coloured side quads.** A
     single vector fill or disjoint fills use their exact flattened path
     contours. If one filled contour contains every other fill, as the
     Inkscape-authored DeepSand logo's opaque rounded-square background does,
     that outer contour is the exact silhouette and embedded reference images
     are ignored. Other overlapping or clipped/masked/filtered artwork is
     rendered filter-free at up to 2048 px, traced at solid alpha (>128), and
     simplified to at most 1000 contour points. Moore-neighbour boundaries close
     every outer component and enclosed hole before side quads are built; an
     earlier open-loop tracer closed broken contours with chords across the
     artwork, and those chords became huge fan-shaped side walls. Dropping
     filters keeps blurred shadow halos out of the silhouette; tracing solid
     alpha keeps them out of the side colours. Front and back reuse the source
     document in the same object-space orientation; only the outward normal
     flips, because the side wall joins their silhouettes and a prism's
     cross-section must equal every end face. Side colour is
     sampled *past* each contour edge's own treatment: artwork often has a dark
     bevel, outline or shadow a few percent wide, and a fixed pixel offset lands
     inside it on some corners only. But a single deep sample over-corrects:
     at 7 % of the Skulltula it reached the glowing eye and painted one head wall
     blue. So: four points *along* the edge, a shallow (3 %, counts double) and a
     deeper (5.5 %) probe on both sides of the edge, plus the midpoint; every
     valid sample votes and the majority wins. A bevel or a small interior
     feature is then a minority. The inspector's Side colors control
     has three modes. Exact paints each quad with that flat sample. Smooth
     blends the bands into each other: the sampled colour field is denoised with
     a circular median (the raw samples flicker between shades and stripe edges,
     and averaging them directly washed the wall to its mean — it turned olive),
     then feathered with a circular triangular blur a fraction of the contour
     wide, so a wide band keeps its colour and each boundary becomes a ramp.
     Each quad is then filled with a linear gradient along the contour between
     its two feathered vertices. A report that the walls were "all separated
     with clean cuts instead of smoothly blending into each other" is what this
     pass exists for; an earlier version ramped along the *depth* instead, which
     kept the cuts. The stroke follows the same gradient, and a projected edge
     shorter than 0.75 px falls back to the flat fill because a zero-length
     Canvas gradient paints nothing. Solid is the **default** mode: every wall
     takes one authored colour, picked from a colour picker that appears under
     the row. The colour is taken from the artwork itself — the most frequent
     *chromatic* sample, not the average or the mode, because the mode of a
     striped artwork is whatever covers most of the contour (black on the
     Skulltula, which reads as a hole) and averaging black with yellow gives a
     muddy olive. The sampled colours stay on the object, so Exact and Smooth
     come back untouched.
     A plane uses its plane fill. Each quad is filled and stroked separately
     with its own colour; grouping quads into one compound path caused
     nonzero-winding cancellation and transparent side bands. The side wall is pushed a hair past both end
     planes so antialiasing cannot leave a transparent hairline where it meets
     an end face. The band is one separate entry, painted behind the surviving
     end face and depth-sorted internally far-to-near, so changing which end
     survives culling cannot make it disappear: the logo's
     132 edges would otherwise mean 132 full-canvas rasters per frame. Side
     quads are near-clipped as polygons rather than dropped. Edge-on, when both
     end faces are culled, that same side entry keeps the solid visible. Cube
     face docs/scenes and the one-pixel side document are cached, because a drag
     rebuilds every side matrix on each pointer move; the side entry cache key
     includes `sideColorMode`, or switching Exact/Smooth would keep the old
     canvas. Side picking tests the exact silhouette, not the document
     rectangle, so a star's bands remain
     grab-able. A cube face drag resizes one box dimension; an extrusion
     front/back changes signed depth. Signed depth lets a flat plane extrude in
     either direction, and dragging the active end through the fixed end swaps
     which face points outward while the fixed face stays in place. An extrusion
     side scales about the opposite side's plane so that side stays fixed instead
     of sliding along the normal, and it snaps to the artwork's own x or y axis
     and scales in local space: a rounded corner's normal is diagonal, and a
     rank-1 world-space scale along it sheared the solid (the drag "extruded it
     diagonally"). These objects carry `faces`, so the retained GPU
     backends reject them and the per-plane compositor draws them. One drag is
     one undo step.

127. **An extrusion's end faces and its side wall must share one cross-section.**
     Both ends print the document with the same object-space mapping; only the
     outward normal flips. The far face used to be built as
     `rotateY(180) * translate(0, 0, half)`, which mirrored its artwork in x
     while the side quads were traced from the unmirrored contour. On the
     x-symmetric star and logo that was invisible; on any asymmetric artwork
     the visible face slid out of its own band and the band showed through the
     transparent half of the document rect, which reads as holes in the solid.
     The fix is a z-only reflection (`diag(1,1,-1)` with the outward normal),
     not a rotation: a proper rotation that maps +z to -z must also flip x or y.
     Viewing a plate from behind still looks mirrored because the camera flips;
     mirroring the geometry too mirrors it twice. `probe/x1-extrude-asymmetric`
     plus the IoU check in `tools/extrude-check.mjs` pins both depth signs.
     The side entry handed to the painter must also keep the face record
     (`{ ...face, root }`), not a reduced `{ side, root, fill }`: dropping
     `vertexColors` made the Smooth mode a flat fill with the correct toggle
     state, which is why the flag-only check passed.

128. **A closed extrusion never paints an end face over its own walls, and its
     walls are depth-sorted inside the band canvas.** Three faults combined into
     "faces but see-through from various angles":
     (a) the band took `max(endFaceDepths) + 0.01`, which is right for a
     front-only lens (one cap survives culling) but put it behind *both* caps
     when a 360 lens draws both, so the far cap painted its artwork over the
     side wall;
     (b) once the band sat between the caps, the "near" cap by entry depth was
     still painted over the wall whenever the camera sat beside the slab, where
     both caps face away — entry depth is view-space z, and from the side both
     caps tie while the wall is nearer in ray distance;
     (c) all walls share one canvas and were drawn in contour order, so a wall
     on the far side of the solid could paint its flat colour over the wall
     facing the camera. That is the "one wall looks right, the others glitch"
     half of the report.
     The fixes: cull a back-facing end cap of a closed extrusion under *any*
     lens (back-face culling of a closed solid, not discarding geometry behind
     the camera — `nearClip: false` still keeps everything else), keep the band
     between the surviving caps in painter order, and stable-sort the side quads
     far-to-near by their centre's camera distance in `drawExtrusionSides`.
     A fisheye is not required to be dramatic: `nearClip` is false for any warp
     above 0, so the view can look rectilinear and still show the bug.
     `probe/x2-extrude-two-tone` (red rim, green centre) pins it: the band
     samples the rim, so green on a wall can only be an end face bleeding
     through. Down the axis exactly one green blob (the near cap); from the side
     none. `tools/extrude-check.mjs` asserts both.

129. **Side colours sample the fill, and a side drag scales one local axis.**
     Three traps in the same neighbourhood:
     (a) A fixed pixel offset from the contour sits inside the artwork's own
     edge treatment on *some* corners only. The DeepSand logo's rounded square
     has a dark bevel a few units wide; at 8 px the two top-left corner quads
     sampled `#131722` and painted black stripes along a wall that was otherwise
     `#001e4d`. Sampling deeper is only half the answer: at 7 % of the Skulltula
     the probe reached the glowing eye and painted one head wall `#3500c0`,
     because the only blue in the artwork is the iris. The sampler therefore
     takes several points *along* each edge, a shallow and a deeper inward probe
     on both sides (the shallow one weighted double), plus the midpoint, and
     lets the valid samples vote. A bevel or a small interior feature is a
     minority and cannot become the wall colour.
     (b) Smooth blends the bands along the contour, and it has to denoise
     first. The samples along a contour flicker: neighbouring vertices land on a
     stripe edge, a bevel or a shadow, so 405 of 469 vertices started a new run
     on the Skulltula, and a plain blur averaged that to the mean (the wall
     turned olive). `sideBandColours` runs a circular median over each channel,
     which removes the flicker and keeps a step a step, then a circular
     triangular blur of `count * 0.009` vertices, which turns each step into a
     ramp while leaving plateaus alone. Each quad is filled with a linear
     gradient along the contour between its two feathered vertices, so the wall
     is continuous across neighbours and the bands fade into each other.
     Ramping along the *depth* instead (a lighting ramp from the face rim into
     the solid) kept every band edge a clean cut, which was the next report:
     "the different colors are all separated from each other with clean cuts
     instead of smoothly blending into each other".
     (c) Solid is the default side-colour mode     (c) Solid is the default side-colour mode: every wall gets one authored
     colour, chosen in a colour picker that appears under the row. The initial
     colour is `artworkSideColor`, the most frequent *chromatic* sample — the
     mode would be black on a striped artwork (a hole), and the average of black
     and yellow is a muddy olive. `buildExtrusionFaces` overrides the vertex
     colours without touching `extrusionSideColors`, so Exact and Smooth return
     unchanged. The native picker fires `input` while dragging, so the preview
     applies live and one history entry is committed on `change`;
     `sideSolidColor` is part of `historySnapshotKey`, the scene document and
     the render-cache key. Without the history key entry a colour change was
     silently un-undoable because the snapshot compared equal.
     (d) A side drag used to scale along the grabbed quad's *world* normal with
     `I + s n nᵀ`. A corner quad's normal is diagonal, and a rank-1 scale along a
     diagonal is a shear: the object's local axes stopped being orthogonal
     (cos = −0.024 on the logo) and the artwork skewed. Snap the normal to the
     object's own x or y axis (`snapSideAxis`), measure the pointer along that
     same world direction, and scale the *local* axis about the opposite extreme
     (`T(hinge) · S · T(−hinge)` composed after the object matrix). Local axes
     stay orthogonal, the opposite side is fixed, and the artwork stretches
     without skewing. `tools/extrude-check.mjs` asserts |cos| < 0.005 after a
     corner drag and one axis changed, that no side sample is vivid blue on the
     Skulltula, that Smooth does not grow the yellow pixel count by more than
     2 % (no material bleed), and that Solid paints, saves and undoes.

130. **Performance is measured, and the headless guard is not a renderer
     choice.** Three separate 10x costs were found by timing, not by reading:
     (a) `componentPixels` in `silhouette.js` kept a `Set` of `"x,y"` strings
     and one object per filled pixel. On a 2048 px alpha mask that was 9 s of
     the 11 s Skulltula extrusion; the same walk over a `Uint8Array` mask and an
     `Int32Array` queue is ~75 ms, and the trace now runs on a max-pooled
     768 px alpha mask because the contour is simplified to at most 1000 points
     anyway, and that budget is a frame-rate budget: one quad is one Canvas fill
     and stroke per frame.
     (b) `addDocument` baked filtered artwork at 1280 px synchronously, 4.5 s
     for one Skulltula add. It now starts at 768 px (1.4 s) and
     `syncBakedResolutions` raises it on the first full-quality frame.
     (c) `HEADLESS_RENDER` gated the retained WebGL2 backend off, and
     `navigator.webdriver` is also true in the operator's embedded preview, so
     real sessions fell back to the CPU compositor at drag quality 0.2. The
     guard stays for animation cadence and default choices, not for the
     renderer: harnesses that need deterministic CPU pixels select CPU
     explicitly. With it removed, a vector drag holds quality 1 at 60 fps.
     A tempting fix that measured worse: batching every same-colour side wall
     into one compound `Path2D`-style path before filling. One fill plus one
     round-joined stroke over hundreds of subpaths took the composite from 55 ms
     to 244 ms; per-quad fill and stroke stay. `measure()` reports
     `render.addCost`, `objects[].extrusion.cost` and `extrusion.blend` so the
     next measurement does not need new instrumentation.

131. **An extrusion is two textured caps plus one coloured mesh, and its band
     must not become a depth buffer for the whole scene.** `unsupportedReason`
     in `scene-gl2.js` now rejects only cubes, not `kind === 'extrusion'`, so an
     extruded object stays on the retained WebGL2 path. Each end cap is the
     object's existing baked texture drawn as the same unit quad
     (`entry.root * scale(size)`); the side band is a single mesh, two triangles
     per contour edge, whose corners are computed from `extrusionContours` in
     the band entry's own space (front face matrix + artworkPlacement inverted)
     so adjacent walls share exact vertices. Exact/Solid use one flat colour per
     quad and Smooth interpolates `smoothColors` between the quad's contour
     vertices. The mesh cache is keyed by `object.faces` identity, which every
     command that can change the band (depth drag, contour, `sideColorMode`,
     `sideSolidColor`) replaces, so a camera move only changes uniforms: a
     DPR-2 1816 px drag of the extruded star measures retained: true,
     quality 1, `frameMs` 0.1; before this it fell back to the CPU compositor at
     quality 0.245 and 563x461. An Auto session whose effective backend is
     WebGPU moves itself to retained WebGL2 when the scene gains a faces object
     (`adaptWebGPUScene`), instead of degrading that frame to the CPU
     compositor; the startup Auto choice consults `unsupportedSceneObjects` for
     the same reason.
     Three traps, all measured:
     (a) Depth-sorting walls needs a depth test *inside* one band, but a depth
     buffer shared by every band would turn `renderPriority` into a depth test
     and let a nearer low-priority solid beat a farther high-priority one.
     `backend-webgl2.js` clears the depth buffer before each band and disables
     the test again for textured quads, so each band sorts its own walls while
     whole objects keep painter order.
     (b) `scene-gl2.pick()` used `camera.rayFromScreen` (view space) against a
     world-space model plane, so every retained pick missed and the rectangular
     `pickByBounds` fallback answered. Caps now intersect the view-space plane
     and sample the baked texture; bands use a double-sided ray/triangle test
     (rejecting back faces made one wall of each pair unselectable) in the same
     view space and the same ray parameter.
     (c) A retained frame has no per-object `off` canvas, which Extrude mode
     used for its alpha gate. `extrudeTargetAt` now targets the end-face
     silhouette (`extrusionSilhouetteAt`, which maps the unprojected point from
     document user space into the centred, y-up contour frame) and the
     projected side quads from `entry.sideFaces`, carried through
     `state.last.entries`.
     `tools/extrude-check.mjs` asserts the retained frame, that a camera drag
     keeps quality 1, and WebGL2/CPU parity at rest (SSIM 0.9936, MAE 0.19,
     0.23 % over 48 on the extruded star with contrasting orange walls; logo
     Exact 0.9886 and Smooth 0.9885). The parity capture reads the canvases in
     the render frame rather than using a page screenshot: the desynchronized
     `#view` underlay can come back blank in a headless screenshot, and the
     retained overlay lives on a separate canvas.


132. **The scene document is `setpiece.scene` v2, and only authored data is
     serialized.** `engine/src/scene-schema.js` owns the format, migrations,
     normalization and object/camera converters; every optional section
     (`colliders`, `triggers`, `rig`, `animations`, `stateMachines`,
     `materials`, `voxel`, `play`) normalizes through one function. Object
     records keep their authored fields (`voxel`, `size`, transforms, levels,
     material IDs) and never their parsed SVG docs, render trees, baked
     textures, face-culled meshes or runtime state. `scene.json` stays
     runtime-shaped so the editor, Play and the Lili game read the same file;
     `schema-check` pins version 2 and fixed-step determinism.

133. **One fixed-step simulation serves editor Play and the exported Lili
     game.** `runtime/game.js` owns `createGame({ scene, input, seed })` with
     `stepFixed()`, `renderState(alpha)`, entity collision, trigger actions,
     animation tracks and state machines; it never reads wall-clock time in
     `stepFixed` and clamps frame deltas. `app/editor/play-controller.js`
     drives the same game through a fixed 60 Hz accumulator and render
     interpolation, and `integrations/lilis/physics-3d.js` wraps the same
     `engine/src/collision.js` world on Lili's plugin contract (delta in
     milliseconds). Stopping Play restores the authored view and never mutates
     the document; previews and exports overlay render maps, not saved
     matrices.

134. **Collision is pure, deterministic and shared; the Lili plugin is only a
     bridge.** `engine/src/collision.js` implements box, capsule, plane and
     voxel-grid shapes with axis-separated movement, step-up retries, gravity,
     grounded state, triggers and queued collision events. The Lili plugin
     converts entities to world bodies, writes back only changed components
     (Jabr warns on redundant writes), preserves `voxelObjectId` on collider
     specs, and collects `entity.voxel` volumes into the physics world. The
     runtime game and the Lili plugin both land the same actor on the same
     voxel top (y=16 in `collision-check`/`voxel-check`).

135. **Lili's stock 2D conventions are not the 3D core.** Setpiece's 3D
     integration lives only in `integrations/lilis/`: `createSetpiecePlugin`
     (WebGL2 retained renderer reading entity x/y/z, rotation, visibility,
     animation and renderPriority), `createSetpiecePhysicsPlugin`,
     `createSetpieceLevel(s)` (player stays on the root list across level
     swaps), `coordinates.js`, `game-api.js` and the exported project
     template. `lilis-engine` is pinned to 1.1.6; exported projects include
     the ESMV license notice, `fs`/`util` shims for Jabr, and work around the
     1.1.6 getPlugins/removePlugin/level-loader quirks without editing Lili.
     Editor Play and the exported project render the same frame at the same
     simulated time (SSIM 0.9989, MAE 0.12 after the V-flip fix in item 113;
     residual 1 px antialiasing edges).

136. **Animation sampling puts easing on the outgoing key and clamps scrub
     wrap.** `sampleTrack` uses `a.easing || b.easing`, so a `step` key holds
     until the next key; `sampleClip` loops or clamps; `blendSamples` blends
     poses for transitions. Previewing a clip at its exact duration clamps to
     `duration - 1e-6`, otherwise a looping clip wraps to frame 0 and the
     preview looks unchanged. Transform tracks are offsets/scale factors
     composed onto the authored matrix; part tracks key `target|part`; the
     display override chain is export → preview → playback → authored matrix.

137. **State machines are data and the renderer ticks them, not the timeline.**
     `engine/src/state-machine.js` is pure: bool/number/trigger parameters,
     condition evaluation, transitions with blend times, trigger consumption
     and `snapshot()`. `runtime/game.js` feeds `speed`, `grounded`, `moving`,
     `jumping` per fixed step; the editor Play panel and Lili renderer call the
     same evaluator. A graph edit or clip change never mutates another object's
     machine.

138. **Material evaluation is world-space and CPU is the oracle.** Checker,
     grid and triplanar presets evaluate from world position/normal in surface
     units, so scaling an object keeps tile size fixed (doubling a cube keeps
     checker size fixed: parity across scale is intentionally ~0.58 SSIM,
     MAE 44.9 because the pattern stays world-sized). Box/plane meshes are
     triangle lists (a box is 36 triangles / 108 vertices); the retained
     WebGL2 shader mirrors `evaluateMaterial` and matches the CPU rasterizer at
     SSIM 0.9985/0.9965, MAE 0.010/0.012. Perspective mesh depth must stay
     affine in `1/view.z`; linear view-z made a 20-unit floor's bottom face win
     half the pixels and dropped Lili parity from 0.9867 to 0.687.

139. **Animation export is deterministic and reuses the still compositor.**
     `exportAnimatedScene` steps the same fixed-step game (Play motion) or
     samples one clip at `fps` and sets an exclusive `state.exportOverride` for
     each frame; the override is always cleared in `finally` and never mutates
     authored matrices. A 3 s clip at 10 fps produces 30 PNGs in a ZIP; frame 0
     equals the still export (MAE 0), repeated exports are byte-identical, and
     a Play export matches the editor Play crop at the same simulated time
     (MAE 0.70, residual 1 px edges). Export renders at the requested output
     size and preserves the same scene order as the viewport.

140. **WebCodecs video is a secure-context path; PNG ZIP is the portable
     fallback.** `VideoEncoder` exists on `http://localhost`/HTTPS in Chromium
     and is undefined on `http://viewer.local`; the export dialog reports the
     missing capability and points at `tools/video-encode.mjs`. The WebM muxer
     writes VP9/VP8 SimpleBlocks with millisecond cluster timestamps from
     microsecond chunks; Chromium decodes the result as 128x72 at 3 s for a
     3 s 10 fps clip. The external encoder unpacks the ZIP deterministically,
     invokes ffmpeg when installed, and otherwise prints the exact command.

141. **A voxel volume is a centred palette-indexed grid, and a 2D image becomes
     an extruded volume.** `engine/src/voxel.js` maps cell `(x,y,z)` to
     `[x - dx/2, x + 1 - dx/2] * cellSize` (and y/z) so the object matrix
     places the centre directly. Import thresholds alpha (>128 default),
     flips image y to up, extrudes every opaque pixel through `depth` cells on
     z with one palette index, and keeps palette order deterministic; images
     over 256 colours quantise to 6 levels per channel (216 colours). Because
     all depth cells share the pixel's colour, front and back faces preserve
     the source pixels; sides sample the same edge cells automatically.
     `faces` overrides may name a face (`front`/`back`/`left`/`right`/`top`/
     `bottom`) or a cell `x,y,z` with per-face hex colours.

142. **Voxel meshes are face-culled triangle lists with normalized vertex
     colours, and CPU/WebGL2 share the colour convention.** `voxelMesh` emits
     only exposed cell faces, two triangles per face, positions/normals and
     RGBA colours in 0..1; `uploadMesh` stores the floats directly, and the CPU
     rasterizer must likewise read `mesh.colors` as 0..1 (dividing by 255
     painted voxels black). Retained WebGL2 and the CPU mesh rasterizer agree
     to SSIM 0.9998, MAE 0.003 on the railing fixture. The derived mesh is
     cached by volume identity and never serialized; loading a saved scene
     rebuilds identical face/vertex counts.

143. **Voxel picking understands both the rendered silhouette and the sparse
     grid.** The DDA raycast works in the volume's local centred space and
     returns cell, palette colour, face normal and distance; it powers the
     legacy rectangular bounds path, while retained WebGL2 picks the same
     triangle mesh and CPU picks the baked entry alpha. Both modes select the
     voxel through its real pixels (and a transparent gap ray misses), and
     `window.__scene3d.raycastVoxel` exposes the grid query for checks.

144. **A voxel collider is a centred voxel grid, not an AABB approximation.**
     `shape: 'voxel-grid'` resolves `voxelObjectId` (the editor links it when a
     voxel object gets that collider), starts at
     `collider.position - dimensions * cellSize / 2`, and tests only occupied
     cells. The object mesh is centred the same way, so a voxel railing placed
     at y=6 with 12 cells is 12 units tall and an actor lands at y=16 (8-unit
     body) in the runtime game and the Lili physics plugin; the editor Play
     actor (44 units tall) lands at y=34. The Lili physics plugin must collect
     `entity.voxel` volumes and preserve `voxelObjectId` on collider specs, or
     the actor silently falls through to the ground plane.

145. **A voxel object stays in the existing world view, with no separate page
     or document stub.** The sidebar Voxel button imports a PNG/WebP/JPEG/GIF
     at depth 4 and cell size 1; the object is `kind: 'voxel'` with
     `doc/scene/renderScene = null`, and `objectRoot`/`objectCorners` use the
     centred object matrix and 3D size. CPU viewport/export, retained WebGL2
     and the Lili renderer render the shared mesh; WebGPU rejects it as
     document-less and Auto adapts to WebGL2. Scene JSON round-trips the
     volume and size, and Play collision uses the same volume. Paint, carve,
     fill and palette-authoring tools are Milestone B (B4), not A8.

146. **Sort solid mesh entries by their farthest AABB corner, in editor and
     Lili renderer alike.** A 400 x 20 x 400 floor cube's centre can sit nearer
     the camera than a 32 x 24 x 8 voxel railing standing on it, so sorting by
     object-centre distance put the railing first and the floor mesh painted
     over it in retained WebGL2 and the CPU compositor (the railing vanished
     in orbit view while staying visible in Play's camera). Map cube and voxel
     entries now use the maximum view-space z over their eight box corners;
     the Lili renderer's mesh draw list uses the same eight-corner key so
     editor Play and the exported game agree. Textured planes keep centre
     depth. The demo's Play camera, floor, railing and teal door stay visible
     from every orbit angle, and `lilis-check`/`voxel-check`/`video-check`
     remain green.

147. **A browser-testable demo is a real scene document, loaded by URL.**
     `demos/slice/scene.json` plus `assets/hero.svg` is the Milestone A slice:
     a checker-material floor, an SVG cut-out character (`Pip`, part tracks on
     `arm`/`head`, camera-facing billboard), idle/walk/jump clips and a state
     machine, a voxel railing with voxel-grid collision, an invisible wall, a
     loading-zone trigger that swaps levels, and a return trigger. The active
     camera is attached behind Pip (`player-camera` attachment, local
     `[0,70,210]`, look-at local point `[0,4,0]`, position lag 0.03 s, rotation
     lag 0.22 s) so Play opens as a third-person follow camera. The editor
     accepts `?demo=<name>`
     (loads `/demos/<name>/scene.json`) and `?scene=<url>`, skips last-project
     restore for an explicit demo, and `?play=1` starts Play after the backend
     settles; `tools/serve.mjs` exposes `/demo` and `/play` redirects for the
     slice. Demo URLs pin WebGL2/Editor and skip the deferred Auto benchmark so
     startup cannot interrupt Play with benchmark frames.
     `window.__demoSceneReady`, `__demoPlayReady` and `__demoSceneError` report
     startup state; `tools/demo-check.mjs` verifies the Node fixed-step path
     (settle, railing block, jump, level swap and return), both browser URLs,
     and that Play's FPS meter reads at least 30 FPS (currently 59-60 FPS in
     headless SwiftShader).

148. **CPU material shading and Play compositing must not allocate or reparse
     per pixel.** The Play demo originally measured 0-3 FPS: profiling 3 s
     showed 2.98 s of script time, dominated by `hexChannels` (7260 samples)
     and `renderMaterialMesh` (1146) because `evaluateMaterial` re-parsed three
     hex colours, allocated vectors and recomputed sin/cos for every covered
     pixel, and the map cube was re-rasterised every frame. Fixes:
     (a) `prepareMaterial` parses colours/trig/tile once and
     `evaluatePreparedInto` writes into a reusable scratch array with scalar
     math; the CPU rasterizer inlines barycentric/perspective interpolation and
     handles material or vertex colours without per-pixel arrays;
     (b) mapped-cube entries are cached like other static entries with the
     material properties in the cache key, so a static floor rasterises once
     per camera/material instead of every Play frame;
     (c) cached entry canvases are blitted only inside their projected object
     rectangle (4 px margin) rather than copying the full viewport four times;
     (d) a `opacity=".85"` rect in the demo hero created a full-canvas layer
     composite every frame, so the asset uses a solid tint instead.
     Measured after: Play rAF interval 16.67 ms, FPS meter 59-60, render
     frameMs ~6 ms, 178 fixed steps in 3 s; `material-check`, `lilis-check`,
     `video-check`, `voxel-check`, `anim-check`, `pick-check`,
     `renderer-check` and `extrude-check` stay green.

149. **The FPS meter says Idle when on-demand rendering is stopped.** The
     meter counts actual renders in the last second; an idle orbit view with
     Continuous rendering off produced 2-5 trailing renders from startup or
     Auto measurement and displayed "2 FPS" while interaction was a full 60 Hz,
     which read as a broken renderer. `updateFpsMeter` now shows `Idle` when
     fewer than two frames were drawn, and `measureLiveFps` returns `null` for
     that case so the status line omits a meaningless rate. During Play,
     dragging, continuous rendering or water animation the real rate is shown
     (59-60 FPS on the demo).


150. **Grid and world axes are editor navigation overlays in every view and
     Play state.** Camera view previously only drew the letterbox mask, and
     Orbit view hid its overlays whenever Play was active, so the grid and axes
     vanished in editor Play and in Camera mode. `paint()` now draws the world
     grid, three axis guides and guide markers clipped to the camera rectangle
     in camera view, and always draws them in Orbit view (page outlines remain
     authoring-only). Play paints the origin crosshair above the frame. The
     overlays are editor-only: `paint()` is not used by image or video export,
     so exported frames stay clean. Orbit, Camera and Play frames all report a
     `gridDebug` patch and three finite `axisDebug` entries.

151. **The timeline is a graph over time and previews every clip target.**
     The Timeline workbench renders a canvas with a time ruler, adaptive tick
     marks, per-track rows (left gutter labels stay aligned with the canvas),
     X/Y/Z coloured channel curves for position/rotation/scale, scalar/boolean
     curves for opacity/visible, diamond keyframes, selected-key highlight and
     a playhead. `applyTimelinePreview` samples the selected clip and creates
     preview entries for every object referenced by any track (object or part),
     so scrubbing previews the whole clip rather than only the selected object.
     `#timeline-tracks .timeline-track` remains the accessible row list (one row
     per track); Clip/Duration/Loop/Add key/Delete key and the scrub slider stay
     wired. Graph interactions: clicking a key selects it and moves the
     playhead there; dragging horizontally retimes (0.01 s steps) and
     vertically edits the value within the row's auto-scaled domain (opacity
     clamped 0..1, visible boolean, scale >= 0.001); dragging a key or clicking
     the graph is one undo step for a completed key drag; pointercancel restores
     the original time/value. `timelineGraphLayout()` exposes the hit geometry
     for checks.

152. **With the timeline open, editing the object in the world edits its
     keyframe, not the authored transform.** `startModal` enters `keyMode` when
     timeline preview is active; G/R/S starts from the previewed pose rather
     than `object.matrix`, updates the preview entry map (multiple selected
     objects share the group transform) and shows `Key · Move/Rotate/Scale` in
     the modal HUD. Confirm writes/updates only the corresponding
     position/rotation/scale track key at `state.timelineTime` using
     `pose - authored` (scale factor = pose / authored), selects the new key,
     pushes one history entry and re-samples the preview; cancel re-samples the
     unchanged clip. The authored `object.matrix` is never touched, so stopping
     or clearing the preview restores the base pose. The inspector shows the
     previewed pose while key editing and applies position/rotation/scale
     changes as keys; the opacity control edits an opacity key. Outside an
     active timeline preview the same controls edit the authored object as
     before. `anim-check` verifies the key value, unchanged authored matrix and
     one-step undo through a real G drag plus a graph key retime/value drag.

153. **State-machine states are directly previewable from the Timeline tab.**
     The timeline header renders a pill per state of the selected object's
     machine (`#timeline-state-switch`), and each state row's name is clickable
     too. Choosing a state sets `state.timelineStateName`, selects that state's
     clip, resets the playhead to 0, samples the clip and repaints the preview
     (the top-level preview object and its `parts` count still reflect the
     selected object for API compatibility). Default-state and state-clip
     changes preview the affected state immediately; an active pill/row is
     highlighted. `previewTimelineState(name, time)` and
     `timelineState().previewState` expose the behavior for checks; the demo's
     Pip pills idle/walk/jump switch clips and produce different previewed
     poses. A state with no clip clears the preview rather than showing a stale
     one.


154. **Camera navigation is navigation, not authoring, and stays available
     during Play.** `/play` auto-starts Play, and the pointerdown handler
     returned immediately while `state.playback.active` was true. Wheel zoom
     had no such guard, so a live demo appeared frozen: zoom worked, but
     dragging did nothing in either view, and Orbit view lost its grid/axes
     because of the Play gate. Camera navigation is now allowed while Play is
     active or paused: left-drag orbits in Orbit mode and moves the scene camera
     in Camera mode, Shift/middle-drag pans, wheel zooms/dollies, and Shift-wheel
     translates. Play still blocks authoring gestures (extrude, modal
     transforms, object picking on click, undo history); a camera-view drag
     during Play records no undo entry and clicking does not change selection.
     `demo-check` drags the real canvas in Orbit edit view, Camera Play view and
     Orbit Play view and asserts both the camera/view changes and the grid/axis
     overlays.


155. **Play animation and camera drags run on retained WebGL2, not the CPU
     compositor.** `renderWebGL2Retained` no longer refuses every animated
     frame. Whole-object position/rotation/scale/opacity tracks are already in
     `entry.root` / `displayOpacity`; part animation is a small SVG texture
     re-render inside `scene-gl2` using the same 2x3 part transforms as the Lili
     renderer. The texture follows projected backing pixels in stable buckets
     (64..1024) and rebuilds the flat scene only when the bucket changes;
     unsupported part animation falls back with `reason: 'animation'`, and
     clearing Play/preview restores the unanimated texture. This removed the
     full-view CPU fallback that made Play depend on JS rasterisation for the
     whole scene. Supporting changes measured on the software host:
     (a) WebGL2 mesh material shaders are specialised per preset (color,
         checker, grid, triplanar), rotation cos/sin are uniforms, checker/grid
         world-plane UVs are computed per vertex, and opaque meshes skip GL
         blending; the full Play floor on SwiftShader went from 11 FPS to
         ~43-50 FPS at DPR 1 (DPR 2 remains GPU-fill-bound on SwiftShader; the
         hardware target is measured with `--hardware`).
     (b) `drawWorldGrid` and `drawAxisGuides` batch constant-alpha pieces into
         ~20-40 Canvas paths instead of ~2000 individual strokes; camera-view
         Play paint dropped from 24.6 ms to ~1 ms at DPR 2.
     (c) Play's retained path reports `partUpdates`/`partUpdateMs` in
         `sceneGL2.measure()`; `demo-check` asserts `retained === true`,
         `glReason === null` and `partUpdates > 0` while Pip animates.
     The CPU compositor remains the fallback when WebGL2 is unavailable and is
     still used by deterministic CPU-pixel checks.


156. **Selection stays available during Play, and selecting never rewrites an
     animated pose.** Play used to skip click picking and return early from
     `paint()` before selection overlays, so clicking the running demo (or its
     scene-list rows) showed no outline or inspector reaction. Play now runs the
     normal click-pick path after a camera drag ends without movement, draws the
     selection outline/camera icon/inspector in both Camera and Orbit views
     (clipped to the camera rectangle), and keeps collision debug overlays and
     page outlines hidden while playing. Retained picking uses the last render's
     playback `root` and the updated part texture; pick entries omit
     `displayParts`, so `scene-gl2` only updates or restores an animated SVG
     texture for render entries and a click on a paused animated object cannot
     reset Pip to the base pose. `demo-check` projects Pip's world pose to client
     coordinates and clicks it during active Play, asserting `selected.id ===
     'actor'`.


157. **Timeline previews win over paused Play, and state buttons show a
     representative pose.** Two independent causes made the animation pane look
     dead: a running Play masked `animationPreview` (and graph pointerdown
     returned early), and idle/walk/jump clips all start from the same neutral
     t=0 pose, so clicking a state at playhead 0 produced no visible change.
     Opening the Timeline workbench while Play runs now pauses it, and any
     timeline interaction (state pill/row, clip/duration/loop, Add/Delete key,
     scrub, track row, value input or graph pointerdown) also pauses a running
     Play. While paused with Timeline open, `previewEntry` takes precedence over
     the frozen playback render map; while running — or paused with Timeline
     closed — the simulation pose wins. Clicking a state pill/row (or changing
     Default / a state's clip) previews the clip's keyframe with the largest
     numeric deviation from its t=0 pose (`timelineRepresentativeTime`), bounded
     to the clip duration; an explicit `previewTimelineState(name, time)` still
     honors the requested time. Graph key hit-testing uses a 10 px radius, the
     selected diamond gets a larger white ring, selecting a diamond updates the
     side property/value controls and enables Delete key, and picking a key
     during paused Play no longer touches the animated texture.
     `demo-check` clicks state pills directly and requires non-zero preview times
     and three different display poses, then resumes Play, opens Timeline, and
     verifies auto-pause plus a changed paused-Play pose when switching states.


158. **State changes interpolate automatically, with an adjustable default and
     per-transition blend times.** A state machine normalizes a `defaultBlend`
     (default 0.2 s); a transition that omits `blend` inherits it, and runtime
     `createStateMachine` uses `transition.blend ?? machine.defaultBlend` when
     switching states. `blendSamples` now fades properties that exist in only
     one clip toward their neutral value (position/rotation 0, scale 1, opacity
     1) instead of sticking at the outgoing value and snapping when the blend
     ends. The Timeline preview plays the selected clip continuously (opening
     Timeline auto-pauses Play and starts playback; the Preview button toggles
     it; graph key selection, scrubbing, value editing and Add/Delete key pause
     it). Clicking a state while the preview is playing starts a smoothstep
     blend from the current clip/time into the target state's clip over the
     transition's blend time (pair transition, else `defaultBlend`), then loops
     the target clip; a finished non-looping clip restarts from 0 when played
     again. `advanceTimelinePreview(dt)` steps the same logic deterministically
     for tests. While Play is paused with Timeline open the preview overrides
     the frozen playback pose; starting Play removes the preview so the
     simulation pose wins. The Timeline state area is two columns: states and
     default settings on the left, transitions on the right with a numeric
     blend field per transition plus the machine's default blend; both edit
     with one history entry and survive `scene.json`.
159. **The slice animations are deliberately distinguishable in world space.**
     Idle/walk/jump used to differ by only 2-4 art units while the graph showed
     larger relative curves, so switching states looked static. `hero.svg`
     splits the legs into `leg-left`/`leg-right` parts; idle bobs 4 units with a
     3 degree lean and arm wave, walk bounces 10 units, swings the arm through
     16 units and alternates the legs with a +/-7 degree lean, and jump squashes
     to 1.28 x 0.72 then stretches to 0.82 x 1.25 with the arm and legs tucked.
     `previewTimelineState` without an explicit time advances a zero playhead to
     `timelineRepresentativeTime` — the non-zero keyframe with the largest
     numeric deviation from t=0 — so even a paused state pill shows a
     characteristic pose (demo: idle 0.6 s, walk 0.15 s, jump 0.3 s). The demo
     transitions use 0.18-0.25 s blends and a 0.2 s default.
     `demo-check` asserts the three representative poses differ, that a live
     jump->idle preview transition has the authored 0.22 s duration and
     half-blend midpoint, that paused-Play transitions honour walk->jump 0.18 s,
     and that the transition/default blend controls write back to the machine.


160. **Animated SVG parts are baked with enough margin to never clip.** Retained
     backends baked a document into a texture sized to the viewBox (and the CPU
     compositor blitted only the projected object rectangle), so a part moved
     outside [0, width] x [0, height] — Pip's head lifting during Jump, the arm
     swinging right during Walk — was cut off at an invisible rectangle. The
     new `engine/src/animation-bounds.js` samples every part-track key time
     against a temporary user-space scene (`applyPartTransforms` + `partBounds`)
     and computes directional margins from the real geometry bounds plus a small
     antialias safety. For the demo character the result is `{left:1.54,
     top:3.54, right:3.54, bottom:4.54}` user units. Retained SVG textures in
     `scene-gl2.js` and `integrations/lilis/renderer.js` bake with the padded
     view offset, and the quad model shifts by `-padding` and scales by
     `size + padding` so the original document rect stays in the same world
     position; pick sampling maps the full padded texture, so transparent margin
     clicks through. `scene3d` stores the padding on `object.animationPadding`
     (signature-cached so key edits invalidate it), pads CPU blit `entryCropRect`
     and compositor overlap rects, and reports it in `measure().objects[].animationPadding`.
     `animation-bounds.js` is in the Lili vendor bundle list. The padded quad
     keeps Lili parity unchanged (0.99868 / 0.1339) and the Jump head renders
     round rather than flat-topped.
161. **Selecting a keyframe boxes its target part and draws its trajectory.**
     `drawKeyframeOverlay` runs after the normal blue selection outline whenever
     Timeline is open and Play is not running. It walks the object's user-space
     tree read-only (local matrices + the entry's 2x3 part deltas, never mutating
     `object.scene`), computes the targeted part's user-space bounds for the
     current preview pose, maps that quad through `objectDisplayMatrix(override)`
     + `artworkPlacement`, and draws an amber box with corner ticks and a compact
     `part · property` label; object-level keys box the whole object. The motion
     trajectory samples the selected clip at 48 intervals plus every key time:
     position tracks trace the shape centre, while rotation/scale tracks trace
     the bounds corner farthest from the user origin so arcs and expansion are
     visible even when the pivot is stationary. It draws a dark-outlined amber
     polyline with a midpoint direction arrow, keyframe diamonds (selected key
     white), and a white current-playhead marker; the path respects near
     clipping and the camera-view region clip. `measure().keyframeOverlay`
     exposes target/part/property/box/boxSize/current/trajectory for checks.
     `demo-check` clicks the Jump arm key and asserts an arm-only box
     (14 x 59 px) with a >20 px trajectory and >8 points, then clicks the scale
     key and asserts the corner trajectory mode; `anim-check` verifies the
     padding calculation. The overlay also works on the CPU compositor.
     Item 191 generalizes this into a persistent motion path for every object
     kind and camera with a node at every keyframe.


162. **Vector assets are automatic outliner groups whose rows are their nested
     SVG parts.** An SVG object with keyed parts (`collectParts`, derived from
     the user-space tree and cached per scene) renders as a dark group-like
     object row (`vector-group`) with a disclosure chevron; its children mirror
     the `parentKey` hierarchy (hero: `legs` group containing `leg-left` and
     `leg-right`, then `body`, `arm`, `head`, with 14 px indentation per level).
     Nested part groups (`vector-part-group`) have their own collapse animation,
     descendant count and disclosure; leaf parts (`vector-part`) show their SVG
     tag or `PART`. Part rows use their own classes, so existing document-group
     selectors (`.object.group`) and document `groups` are never confused with
     the derived vector tree, and nothing extra serializes to `scene.json`.
     Every SVG object row starts collapsed by default, including the default
     DeepSand logo and any newly added vector; `state.vectorExpanded` records
     IDs the user explicitly expanded, and both it and the nested-group
     `state.vectorPartCollapsed` Set reset on scene load/new project. Expanding
     the object row reveals the nested part rows; `tools/demo-check.mjs` checks
     the collapsed initial state (`aria-expanded="false"` and collapsed child
     wrapper), verifies expanding reveals the nested parts, and checks a newly
     added logo starts collapsed with its part rows still rendered only after
     expansion.
     Selecting a part is a sub-selection: `selected`/`selectedIds` stay on the
     owning object so Timeline, Play and inspector keep working, while
     `state.selectedPart = { objectId, part }` drives the UI. The blue selection
     outline boxes only the part's transformed bounds (via `partUserBoundsAt`),
     the owning object row stops being highlighted, the part row is current,
     the inspector reads `Pip · arm` / `PART`, and one undo/selection change or
     camera/group/range selection clears the part. Viewport clicks perform a
     read-only tree hit test over flattened shape polygons with the element's
     fill rule and the current preview/Play part deltas, choosing the latest
     painted keyed part containing the point and falling back to the whole
     object on transparent/unkeyed areas. Timeline Part syncs both ways:
     selecting a part row sets the Part dropdown, changing the dropdown or
     selecting a part key/track highlights that part row, and Add key records a
     part track. APIs: `selectPart(objectId, partKey)`, `clearPartSelection()`,
     `vectorParts(objectId)`, `measure().selectedPart`. `demo-check` asserts the
     derived keys/depths, part-row selection, viewport head/arm/body picking,
     nested group collapse/expand, object-row reset, and arm -> Timeline Part
     sync.


163. **Viewport part editing is the Edit mouse tool; tree part editing works in
     every mode, and G/R/S/inspector affect only that part.** `selectPickedObject`
     runs the SVG part hit test only when `mouseMode === 'edit'`; Select, Extrude
     and placeholders always select the whole object in the viewport. Outliner
     part rows still select parts in any mode. Authored per-part transforms are a
     `partTransforms` map on the object (key -> 2x3 affine in the part's parent
     space), merged with animation places as `animation * authored` for
     rendering, picking, padding, bounds and Lili export, and serialized in
     `scene.json` (normalizeObject + objectToDocument + objectFromDocument) and
     history snapshots. `beginPartModal` / `partUserTransformForModal` implement
     G/R/S in the part's document plane: G unprojects the pointer onto the object
     plane and converts world deltas into the parent frame, R composes an
     in-plane rotation around the part bounds centre, S composes axis/uniform
     scale around that centre, and the delta becomes `parent⁻¹ * G * parent *
     start`. Ctrl snapping uses the normal 1 / 5° / 0.1 steps; X/Y axes constrain
     plane axes, Z (or no axis) rotates in the artwork plane, and out-of-plane
     rotation is not representable in a flat SVG part. The WebGPU renderer
     rejects frames with authored part transforms (`part-transform`) and adapts
     to retained WebGL2 when available, else the CPU compositor. While Timeline preview is paused
     the same gesture edits the preview part matrix and confirm writes `position`,
     `rotation` and/or `scale` part keyframes at the playhead (pivot compensation
     included) without touching authored `partTransforms`; Esc/cancel restores
     the start matrix or preview. The inspector shows the selected part's affine
     TRS and writes back to `partTransforms`; Reset transform clears that part's
     authored delta. Animating parts outside the viewBox expands retained/CPU
     texture padding automatically (`animationPaddingFor` signature includes
     authored transforms). Retained pick entries now carry `voxelMesh`,
     `meshMaterial` and `material` markers from the render entries, fixing a
     latent pick failure in scenes with the voxel railing that had been masked by
     the rectangular fallback and made moved parts unpickable. `demo-check`
     covers Select-vs-Edit picking, tree editing in Select mode, move/rotate/
     scale isolation, undo, inspector edit and Timeline part keyframe editing;
     `schema-check` covers partTransforms persistence.


164. **Part editing stays interactive by adapting the CPU re-raster bucket, not
     by dropping frames.** Every pointer move during a part transform changes
     the authored part matrix, which invalidates the retained SVG texture.
     Re-rasterising the whole DeepSand logo through the CPU reference at its
     projected 1024 px bucket measured 241 ms per update (4 FPS at DPR 2,
     reported by the operator as 0-5 FPS with the pencil tool). `scene-gl2`
     now receives `partPreview` / `partAdaptive` flags from the render entries
     and chooses a part texture bucket from `PART_BUCKETS` starting at 128 px
     during an active part drag or animation preview, measuring each update:
     above `PART_PREVIEW_BUDGET_MS` (5.5 ms) it drops one bucket, below half
     the budget it raises one toward the projected target, and when the drag or
     animation ends the next render forces the full projected bucket even when
     the transform signature is unchanged (`previewBucket` reset triggers the
     upgrade). Camera drags are untouched: the retained scene still draws the
     existing full-resolution textures at DPR 2. `animation-bounds.js` also
     reuses one user-space scene per document for padding bounds, because
     `applyPartTransforms` always recomputes matrices from locals. Measured in
     the editor at DPR 2: Pip drag update 14 ms -> 3.7 ms, DeepSand logo drag
     update 241 ms -> 3.7 ms; in the software WebGL host the logo drag rose
     from 4 to 22 FPS, with the remaining frame time being the SwiftShader
     floor/canvas fill (the hardware target is 60+). The full-quality texture
     is restored on release/confirm, so resting and exported artwork keep the
     original resolution.

165. **Multi-part selection is ordered, with a primary entry for single-part
     consumers.** `state.selectedParts` is the authoritative ordered list of
     `{ objectId, part }` entries; `state.selectedPart` is always the last
     (primary) entry so existing inspector/timeline code keeps working. Viewport
     part picking in the Edit pencil tool uses Shift to add and Ctrl/Cmd to
     toggle; tree part rows use the same modifiers in any mouse mode, while
     Select/Extrude only select whole objects in the viewport. Owner objects are
     synced into `selectedIds` so parts from different SVG objects can be
     selected together, and history snapshots persist the part selection so
     undo/redo keeps the same parts active. Every selected part draws its own
     box (primary gets handles), the inspector shows `N PARTS`, and the panel
     count reflects the part entries.

166. **Alignment, distribution, anchors and overlap packing work on selected
     parts.** When parts are selected, `selectionEntries()` returns one
     `kind: 'part'` unit per part instead of the owner objects. Each unit's
     bounds are the **world AABB of the part's visual bounds** (including scaled
     stroke reach), projected through the object's authored matrix and
     `artworkPlacement`. Translating a part resolves the world-axis delta onto
     the object's plane (least squares), then into the part's parent frame, and
     composes the translation onto the authored `partTransforms` delta. Parts
     across objects align together: a pasted hero's arm aligned its world X-min
     to the original's 12.52. Relative to: Last selected uses the primary part
     as the fixed anchor; Move selection as group, Distribute and Remove
     overlaps share the same units; Rearrange stays disabled because parts have
     no render priority; preserve-group mode is ignored for parts. Every command
     records one history entry and preserves the multi-part selection.

167. **Multi-part G/R/S shares one pivot, and timeline keys write every selected
     part.** `beginPartModal` snapshots every selected part target (object, part,
     parent matrix, authored/animation deltas), computes a shared world pivot
     from all visual bounds and maps it into each object's plane. For parts on
     one object the same user-space transform is applied to every target through
     `parent⁻¹ * T * parent * start`; for parts spanning objects, grab converts
     the primary user delta into world space and back into each target's plane,
     while rotate/scale use the mapped pivot. The HUD shows `N parts · Move`.
     While Timeline preview is paused, confirm writes `position`, `rotation`
     and/or `scale` keys at the playhead for every target that changed, without
     mutating authored `partTransforms`; Esc/cancel restores every target.
     One drag is one undo step, and undo restores the multi-part selection.

168. **Part padding and overlays use visual bounds, including scaled strokes.**
     A part transform scales its stroke as well as its geometry: the DeepSand
     logo shackle (`rect3`, stroke-width 5.7) expanded 10x has a 57-unit stroke,
     extending 28.5 user units beyond its path bounds. Geometry-only padding plus
     the 6-unit safety margin clipped the expanded sides (the operator's
     screenshot). `visualNodeBounds` expands every stroked shape by
     `strokeWidth / 2 * (miter ? clamp(miterLimit, 1, 4) : 1)` before applying
     the part matrix; `contentPaddingForAnimations` and the editor's
     `partUserBoundsAt` (selection boxes, keyframe overlay, pivot, alignment)
     use it. A Node render of the shackle at 3x and 10x reports zero non-empty
     pixels on any padded-texture border, and `anim-check` asserts the margin and
     edge coverage. Padded texture scale is also bounded by the 8192 px / 24 MP
     source budgets so an extreme expansion cannot request an oversized surface.

169. **Part rotation and scale animation pivot around the part, never the
     document origin.** `partMatrix` used `M4.composeMatrix(position, rotation,
     scale)`, so adding a 49 degree rotation key to a part that already had a
     position track orbited the part around the parent's `(0, 0)` and flung it
     far outside the SVG (the operator's screenshot; `rect3` centre is ~40 user
     units from the layer origin, so the origin orbit displaced it ~33 units).
     `parts.js` now exports `partRestPivot(scene, key)` (cached WeakMap): the
     visual-bounds centre of the part subtree in its parent/delta coordinate
     space. `partMatrix(tracks, fallbackPivot)` composes `T(position) *
     T(pivot) * R * S * T(-pivot)`, using `tracks.pivot` or a caller fallback;
     a rotation-only track leaves its pivot fixed. `sampleClip` carries
     `track.pivot` onto sampled part tracks, `blendSamples` preserves it,
     `scene-schema` serializes it, `animation-bounds` falls back to the scene
     rest pivot, and all editor samplers pass a live fallback through
     `partPivotForTrack` (which applies the authored part delta so an animation
     rotates the statically posed part in place). Pivots are hydrated on scene
     load, history restore, `upsertAnimation` and before save, and refreshed
     whenever `setAuthoredPartMatrix` changes a part. `applyPartModalKeyframes`
     converts decomposed deltas back into stored position keys by subtracting
     `pivot - R*S*pivot`: a single-part rotation writes position 0 (no bogus
     compensating translation) while shared-pivot multi-part rotation writes the
     orbit offset. Tests: `anim-check` checks fixed pivot / rotated point /
     sampled pivot / blended pivot / no origin-orbit padding; `schema-check`
     preserves `pivot`; `demo-check` adds a 49 degree arm rotation through the
     real Timeline Add key UI on top of its position track, asserts the sampled
     pivot is `[31.5, 25.25]`, the rendered part centre shifts < 6 units, and
     undo removes the track.

170. **Animated SVG parts render from full-resolution baked layers, not a low-res per-frame re-bake.** The adaptive preview bucket kept FPS but made vectors visibly soft while viewing/editing animations (operator report). `engine/src/part-layers.js` analyses a user-space scene into ordered static paint segments and animated part subtrees; `scene-gl2` bakes each layer once with `renderFrame` at the full projected bucket (part textures multiplied by the clip/authored scale budget, capped by the 8192 px / 24 MP source budget) and draws quads whose models apply the part delta in user space (`parent * delta * parent⁻¹` conjugated into the part's parent frame). Scrubbing/key editing only changes quad models; the plan key includes bucket, part keys and scale budgets, not key values, so frames cost 0 CPU raster work. Static segments preserve effect groups (logo's luminosity stripes stay in the lower segment); nested animated parts, a part inside a clip/mask/filter/opacity/blend layer, filters in a layer, or object opacity < 1 fall back to the adaptive path. Measured: logo plan = 3 textures, ~70-75 ms one-time bake, 3 draws, 0 partUpdates across scrubs at bucket 640 (the old adaptive preview dropped it to 128); hero plan = 5 textures, 7.8 ms one-time, drawCalls 10. CPU/WebGL retained parity at an animated pose is SSIM 0.9952, MAE 0.24, 0.24 % over 48. The static Canvas2D underlay (background/grid/page outlines/axes) and the selection overlay are cached by camera/object/selection signature during retained playback, and the Timeline graph/time DOM refresh is capped to ~30 Hz while playing; on the software SwiftShader host a closed-panel animation preview holds 60 FPS and the open Timeline holds ~59-60 FPS after the underlay/overlay cache and Timeline graph/time DOM throttling (measured 60 closed, 59 open; hardware target 60+, with no per-frame CPU rasterisation).

171. **Animations keep playing outside the Timeline panel, and default scenes auto-play.** Closing the Timeline (`setWorkbenchPanel(null)`) no longer calls `pauseTimelinePreview`; the preview rAF loop runs independently of the panel, `advanceTimelinePreview` resolves state speed/loop from the preview's own object rather than whichever object is selected, and the Timeline graph/time DOM updates are gated off/throttled while hidden or playing. On scene load (`applySceneDocument`), a scene with exactly one animation clip or a single-state state machine whose state has a clip starts its preview automatically at full retained quality; multi-state demo scenes still require opening Timeline or Play so existing behaviour is unchanged. `sceneSnapshot()` includes all asset bytes (`allAssets: true`) so a loaded scene can be re-created from a snapshot. `demo-check` asserts closing Timeline keeps `playing`/`preview` true and advances time with a retained plan; a single clip and a single-state machine both auto-play after `loadSceneSnapshot` with non-zero time; and Play animates through the retained plan.

172. **The retained part-layer plan also serves static Edit-tool transforms and
     picking.** Part layer plans are no longer gated on animation preview or
     Play: `renderWebGL2Retained` builds plan inputs whenever an SVG has
     display parts, authored `partTransforms`, or a modal part target, so using
     the Edit pencil tool outside the animation view bakes the same
     full-resolution layers instead of falling back to the blurry adaptive
     preview bucket. Translation/rotation drags change only quad models; scale
     budgets are quantized into plan keys so a scale drag re-bakes only at
     budget steps. `state.last.entries` now carries the plan inputs with
     `planOnly: true`, and `scene-gl2.pick` rebuilds the same plan quads and
     samples each layer texture's alpha: moved parts are picked at their
     rendered position, transparent areas still fall through, and the base
     texture is never modified by picking. `demo-check` adds a fresh logo (no
     prior plan), drags `rect3` with G in the Edit tool, and asserts a 10->11
     plan build, +3 layer bakes at bucket 640, retained rendering, and 0
     `partUpdates` during and after the drag; the screenshot shows crisp
     artwork during the modal drag. A logo with a pre-existing plan reuses it
     (no extra bake), so editing an animated object is also instant. A
     continuous Edit-tool drag of the logo at DPR 1 on the software SwiftShader
     host measures 60 FPS, 0 `partUpdates`, and a stable 512/640 px plan bucket
     (the old adaptive preview dropped to 128 px and blurred the artwork); DPR 2
     on software stays limited by the full-screen fill, while hardware targets
     60+ FPS.

173. **Rotation follows pointer orbits around the pivot and accumulates without
     wrapping; keyframes record every complete turn.** The modal rotation path
     used only linear horizontal `-dx * 0.5`; moving the mouse clockwise or
     counterclockwise around the pivot made rotation reverse when horizontal
     movement changed direction ("if you reach the top it flips"), and keyframe
     recording decomposed the matrix back to Euler/atan2 angles at +/-180, losing
     full turns. `updateModalRotation` now tracks the pointer relative to the
     projected pivot (`projectWorld(modal.pivot)`), computes the signed angular
     delta between consecutive pointer vectors, unwraps it across +/-PI, and
     chooses the angular increment when the movement is mostly tangential
     (tangential fraction > 0.35); straight radial drags keep the legacy
     horizontal-dx rotation so existing R-drag tests and behaviour are unchanged.
     `rotationRaw` accumulates transform degrees continuously and `rotationAngle`
     applies Ctrl 5-degree snapping to the accumulated total. Part-space rotation
     is clockwise-positive (`M2.rotate` in y-down artwork space); object/camera
     `axisAngle` uses the inverse sign. `modalTransform` and
     `partUserTransformForModal` rebuild from the stored start matrix using
     `modal.rotationAngle` (AGENTS 32). Pointer moves outside the canvas are
     forwarded to `updateModal` from the window listener so an orbit that crosses
     a panel is not dropped, and the HUD shows the accumulated angle (`1080°`).
     For keyframes, `beginPartModal` samples the raw prior rotation-track value so
     turns accumulate across edits, and `applyPartModalKeyframes` writes
     `startRotation + modal.rotationAngle` even when the final matrix equals the
     start modulo 360; object keyframes write an unwrapped Z key when rotating a
     planar object around the vertical axis (arbitrary tilted view-axis 3D
     rotations still fall back to Euler decomposition). `partMatrix` and
     `M4.composeMatrix` already accept angles beyond 360, so a 0 -> 1080 key
     interpolates smoothly through three complete turns (`anim-check` asserts
     270/810 samples and the 270-degree pivot point; `demo-check` orbits the arm
     pivot 16 steps x 3 clockwise circles and asserts HUD `Key · arm · Rotate
     1080°`, key ~1080, unchanged position key and undo; a two-circle Z-locked
     object orbit asserts -720°; existing straight horizontal part R drags still
     pass).

174. **Edit-tool transforms use the same retained layer path with or without the
     animation pane.** Four pane-dependent costs/behaviours were found:
     (a) the part-layer plan was first built on the initial rotation pointer
     move when a part was transformed, while opening/using the Timeline prebuilt
     it from the animation preview; a 1024 px logo plan bake (264 ms on this
     host) was therefore a one-time hitch in Edit-tool rotation until an
     animation-pane rotation had warmed it. `renderEntries` now includes every
     `selectedPart`/`selectedParts` key in the plan request (not just active
     modal targets), so selecting a part in Edit mode or the outliner pre-warms
     the same key set (clip tracks + selected parts) the coming R/G/S modal
     uses; `beginPartModal` also requests a render. Translation and rotation
     keep the plan key/budgets stable, so the drag itself performs zero bakes.
     `demo-check` asserts selection raised `partPlans`/`partPlanBakes`, then a
     drag and a 360-degree rotation reused that plan with zero additional bakes
     and zero `partUpdates` at bucket 640.
     (b) static authored edits called `refreshObjectPartTrackPivots` on every
     pointer move, while animation key mode did not; the refresh is deferred
     until modal confirm/cancel. `sceneEntriesForCamera` also skips
     `animationPaddingFor` while a part modal is active and the retained WebGL2
     plan covers the object (`object.partPlanActive` is set by `scene-gl2`),
     since plan quads do not read padding; the next post-modal render refreshes
     it for CPU fallback/export.
     (c) only single-clip/single-state scenes auto-played outside the Timeline;
     opening and closing the panel left multi-state animations playing while a
     fresh load stayed static. `autoStartDefaultAnimationPreview` now starts any
     state machine's `defaultState` (or the first clip targeting an object) on
     load, so `/demo` plays the actor's idle state before Timeline is opened;
     `tools/demo-check.mjs` captures and pauses that initial preview for
     deterministic part-edit assertions, then tests single-clip and single-state
     snapshots again.
     (d) starting a modal transform while preview was playing left the playhead
     advancing in the open-pane key mode (and the preview overriding static
     edits when closed); `startModal` now pauses timeline preview for the drag,
     so both contexts freeze the same timestamp and resume only explicitly.
     `autoStartDefaultAnimationPreview` skips `?play=1`/`?autoplay=1` so game
     playback startup is unchanged.

175. **A static Edit-tool scale keeps the pre-warmed plan budget for the whole
     drag and re-bakes only after confirm.** Live authored scale crossed
     `PART_SCALE_BUDGET_STEPS` (1 -> 1.25 -> 1.5 -> ...), so every threshold
     invalidated the plan key and re-baked all layer textures mid-drag, making
     part scaling outside the Timeline laggy while animation key mode (whose
     plan uses the clip's maximum scale key and commits only on confirm) stayed
     smooth. `beginPartModal` now snapshots `planBudgetsByObject` from
     `objectPartPlanInfo` before a static modal, and
     `renderWebGL2Retained` overrides the live plan budgets with that locked
     map while the modal is active. Translation, rotation and scale drags
     therefore only update quad models with zero plan rebuilds; when the modal
     ends, the next render recomputes the final authored budget and bakes the
     larger-scale plan once at full resolution (scale preview during the drag
     uses the plan resolution captured at modal start, matching the animation
     confirm behaviour). `demo-check` pre-warms the logo plan at bucket 640,
     drags rotation with zero extra plans/bakes, then drags a 1.7x scale:
     `partPlans`/`partPlanBakes`/`partUpdates` stay unchanged during the drag,
     and after Enter exactly one new plan is baked for the final scale. A
     continuous DPR-1 software Edit-tool scale measures 60 FPS with 1 plan / 3
     bakes before and during the drag.

176. **Ctrl+wheel cycles the mouse-mode strip.** `handleMouseModeWheel` in
     `scene3d` normalises wheel delta units, accumulates trackpad deltas and
     consumes one mode per 24-unit threshold, so one wheel notch or gesture
     moves exactly one button in strip order (Select -> Edit -> Extrude ->
     Placeholder 3 -> Placeholder 4 -> Select; scrolling up reverses). The
     canvas wheel handler intercepts Ctrl/Meta before zoom/navigation and a
     window-level `{ passive: false }` wheel listener handles the same chord
     over the sidebar/outliner while skipping already-prevented events, so the
     browser page zoom never fires and there is no double step. Plain wheel
     still zooms/navigates without changing modes. `tools/demo-check.mjs`
     asserts wheel-down x3, wheel-up, and wheel over the outliner produce the
     expected mode sequence and a plain wheel leaves the mode unchanged.
177. **Part opacity and per-part eyes are authored per-part state with full
     renderer, picking, persistence and runtime support.** Schema fields
     `partVisibility` (false entries) and `partOpacity` (0..1, <1 entries) are
     normalised by `normalizePartVisibility`/`normalizePartOpacity`, preserved
     in `normalizeObject` and `objectToDocument`, cloned in history/copy-paste,
     included in `historySnapshotKey`, sorted in scene JSON, and reported by
     `measure().objects[]`. Engine `applyPartOverrides` marks hidden subtrees
     (`node.partHidden`) and own layer opacity (`node.partOpacity`), and
     `compile.js` skips hidden nodes and wraps a part opacity in one `layer`
     alpha (overlapping fill/stroke must composite as a group, not as separate
     alpha). `partStatesForScene` returns effective hidden (including hidden
     ancestors) plus own opacity; `part-layers.js` records `hiddenOrder` so
     hidden subtrees are pruned from static layer bakes and skipped requested
     parts produce no interval. Retained WebGL2 isolates every visibility and
     opacity key plus every clip-track part as its own plan item; the static
     visibility signature is part of the plan key (eye toggles re-bake once),
     while the layer root's own opacity/visibility are deliberately excluded
     from the texture and applied live from `entry.partStates` to each quad in
     `buildObjects` (hidden or opacity <= 0 items are skipped, opacity
     multiplies object opacity). Dragging the opacity slider or scrubbing a
     part opacity track therefore updates uniforms with zero plan re-bakes and
     zero `partUpdates`; picks rebuild the same items, so hidden/zero parts
     click through. The legacy CPU path receives combined overrides through
     `renderFrame(..., { partOverrides })`, its cache key includes static part
     appearance, export passes combined overrides, and the fallback retained
     texture signature includes appearance so nested/effect-layer objects
     update too. `runtime/game.js` emits `animation.partStates` via
     `objectPartStates` for Play, and `runtime/runtime.js` applies authored
     part overrides when baking an SVG (per-override texture cache key).
     Outliner vector-part-group (layer) and vector-part rows replace the
     eye spacer with `makeEyeButton`; row `paddingLeft = depth * 14px` places
     the eye on the same indented grid as the row name (layer rows 14 px, leaf
     parts 28 px) and parent visibility dims descendant rows. Toggling calls
     `setPartVisible`, updates `object.partVisibility`, removes hidden selected
     parts, serializes, and records one undo entry (undo/redo restore draws).
     The inspector's Opacity slider targets the selected part(s) when any part
     is selected (title `Opacity of the selected part`), writes the part track
     when Timeline key editing is active, and otherwise edits `object.partOpacity`
     in one history entry. Picking (`vectorPartAtUserPoint` and retained plans)
     and selection outlines skip hidden or fully transparent parts.
     Measurements: `anim-check` rasterises a 50% red part overlapping a hidden
     blue part to alpha 128 / alpha 0 and samples animated part opacity
     0.16/0.24 with visible true/false; `schema-check` round-trips both maps;
     `demo-check` verifies the layer/part eye counts and 14/28 px indentation,
     35% rect3 opacity with unchanged plans/bakes/draws plus undo/redo, hiding
     rect2 drops retained draws 3 -> 2 and adds one plan, scene JSON stores the
     maps, and hiding `layer1` dims every child row then restores draws 3.

178. **Image and animation exports are GPU-accelerated through the retained
     WebGL2 path, yield to the browser, and fall back to the exact CPU
     compositor only when needed.** Animated export previously called
     `renderExportCanvas` (CPU AET path rasterisation) synchronously for every
     frame on the main thread; 300 frames of 1720x1960 artwork blocked the
     browser for minutes. `createGpuExportSession` now creates a detached
     WebGL2 canvas (`preserveDrawingBuffer: true`) with a fresh
     `createSceneGL2Renderer` configured with an export `bakeTarget` and
     `EXPORT_PART_BUCKETS`; `scene-gl2` parameterises its former 1024 px
     constants and honors `clearColor` per render. The session bakes each
     object's texture once at the largest projected object extent * 1.1
     (at least 1024 px, capped by MAX_SOURCE_SIDE), yields between object
     preparations, then each frame runs `sceneEntriesForCamera` +
     `retainedRenderEntries(..., { partAdaptive: false, includeSelection: false,
     includeModal: false })` and draws retained quads/meshes. White/black/
     transparent backgrounds use the WebGL clear colour (the canvas itself is
     encoded or passed to VideoFrame); Viewport gradient composites the GPU
     frame onto the cached 2D gradient canvas. Scenes with baked
     clip/mask/filter documents (`object.baked`), unsupported scene objects
     (cubes without material, Rendered-style material graphs, water top
     meshes), fisheye lenses, or overlapping non-parallel planes fall back to
     `renderExportCanvas`; a failure during encoding restarts the whole
     animated export on CPU so output is never partial. Still export takes the
     same session (and encodes the blob before disposing the context, because
     losing the context clears the WebGL drawing buffer). `exportAnimatedScene`
     awaits `yieldToMain` (requestAnimationFrame with a 20 ms timeout so
     background tabs cannot stall) after each frame, calls `onProgress` for
     `preparing` / `rendering i / N` / `packaging`, and uses fflate's
     asynchronous worker-backed zip with `zipSync` fallback. Results report
     `acceleration` and `timings.prepare`. Measurements on this SwiftShader
     host: 30 frames at 1720x1960 (1 s, MP4) went from 2.47 s wall / 1654 ms
     maximum main-thread gap / 854 ms texture preparation to 1.49 s wall /
     318 ms max gap / 221 ms preparation after projected-size baking and rAF
     yields; the full 10 s 300-frame 1720x1960 30 fps MP4 export finished in
     12.28 s wall with `acceleration: "webgl2"`, 270 ms preparation and a
     368 ms maximum gap while timers kept firing during rendering. `video-check`
     pins `acceleration: "webgl2"` for the still and animated PNG-sequence
     exports, still-vs-frame-0 MAE 0.0172, and Play export MAE 0.769 (1.1 %
     over 48) against the CPU editor Play frame. The CPU fallback remains the
     oracle for unsupported scenes; there is no WebAssembly build.
179. **MP4 H.264 export and the default-on aspect ratio lock.** `engine/src/mp4.js`
     is a dependency-free ISO BMFF muxer: `ftyp` (isom/iso2/avc1/mp41), one
     `mdat` containing length-prefixed AVC samples in presentation order, and a
     `moov` with `mvhd`, `tkhd`, `mdhd` (90000 Hz), `hdlr`, `vmhd`, `dinf`,
     `stsd` (`avc1` + `avcC` from the first WebCodecs output callback's second
     `metadata.decoderConfig.description`), `stts`, `stss` (key chunks),
     `stsc`, `stsz` and `stco` pointing at the mdat payload offset. MP4 codec
     selection tries H.264 level 5.1/4.2 profiles
     (`avc1.640033`, `avc1.4d4033`, `avc1.42003e`, ...) via
     `VideoEncoder.isConfigSupported` with `avc: { format: 'avc' }`; export
     throws the documented external-encoder hint when unavailable, reports
     `codec` and `mime: "video/mp4"`, and gives transparent background a white
     fallback (H.264 has no alpha). `tools/video-encode.mjs` recognizes `.mp4`
     outputs and emits `libx264`/`yuv420p`/`+faststart` while preserving the
     existing WebM VP9 command. `tools/video-check.mjs` exports a 128x72 3 s
     10 fps MP4, verifies ftyp/moov/mdat, `format/mime/fileName/codec`, loads
     it in a `<video>` element (128x72, duration 3 s), seeks to 1.5 s and
     draws 5235 lit pixels, and checks the external MP4 command uses libx264.
     The export dialog's Size row has a chain-link button
     (`#export-aspect-lock`, 24x24, accent pressed state) immediately right of
     height, `aria-pressed="true"` and locked by default. `exportAspectRatio`
     resets with source/default sizes; editing width or height updates the
     partner rounded from that ratio and clamps both to 1..8192, unlocking
     leaves the partner untouched, and re-locking captures the current pair.
     `video-check` drives the real fields and lock through `input`/click events
     and asserts the default/on/off/relock transitions.

180. **HDRI is a cached Rendered-mode sky, never an Editor backdrop, and its
     environment light is spherical-harmonic.** `engine/src/hdr.js` parses
     Radiance RGBE (flat and RLE scanlines), converts LDR equirectangular
     images to linear float RGB, samples equirect directions, projects 9 real
     SH coefficients (raw radiance and Lambert-convolved irradiance/π), and
     rasterizes an ACES-tonemapped sRGB sky. The editor caches one 1024x512 sky
     per asset/rotation/intensity/exposure and draws it with tiled `drawImage`
     calls; camera orbit never samples the HDR per frame. Editor mode draws no
     sky (0 px change before/after loading); Rendered mode draws it behind the
     artwork; the workspace grid and outlines are hidden there (98.92 % of a
     background patch changed, rotation 98.86 %).
     `world.hdri.background` only affects Rendered; `world.hdri.lighting`
     controls automatic image-based lighting, while material Environment nodes
     still sample the environment when it is off. Continuous rendering measured
     60 FPS editor, 60 FPS Rendered HDRI, 59 FPS lit. The HDRI is a normal
     manifest asset (`assets/...hdr`) whose bytes round-trip through scene
     snapshots and project bundles.
181. **World lighting is opt-in, CPU/GPU-consistent, and vertex-lit on retained
     WebGL2 to hold 60 FPS.** `engine/src/lighting.js` is the shared model:
     ambient + HDRI SH irradiance + up to eight directional/point/spot lights
     (direction, position/target, range, cone angle/penumbra) plus material
     emitters. Directional/point/spot cards are authored in the World popover
     and serialized under `scene.world.lighting.lights`; `enabled` defaults
     false so Rendered mode's unlit artwork stays pixel-identical to Editor
     (0 px on an opaque artwork interior patch; the full viewport differs by
     18,860 px because Rendered removes editor overlays),
     and disabling lighting restores unlit pixels exactly (0 px). Lighting
     factors are not clamped before multiplying texture albedo; gamma-2
     encode/decode is shared by CPU and GPU. Retained WebGL2 compiles separate
     unlit and lit programs: unlit keeps the original fast shader; lit
     evaluates `lightingFactor` per vertex and leaves only
     `sqrt(texture² * v_light + emission²)` in the fragment shader (per-fragment
     lighting dropped the 1280x800 logo to 26-29 FPS on SwiftShader; vertex
     lighting restored 60 FPS lit). Lit programs compile lazily on the first
     lighting-enabled frame, so unlit/editor pages pay no extra shader compile
     or GPU-process memory. CPU legacy fallback shades per visible pixel
     by ray/plane intersection and the material mesh CPU oracle shades in its
     loop; CPU vs retained lit measured 2.23 % changed pixels, mean 7.76 levels.
     WebGPU has no lit shader and falls back to lit WebGL2 when lighting is on.
     `world-check` measured 157,415 px changed by lighting, 157,454 px by
     direction, 157,465 px by automatic HDRI light, and 59 FPS lit.
182. **Material output exposes generalized shape and surface channels; height is
     legacy-only.** The output node has Surface, Alpha, Emission, Offset
     (vec3), Normal, Roughness and Metallic. Offset is in normalized local
     object extents (0 = unchanged, ±1 = one primitive extent), compiled to a
     vec3 GLSL expression and consumed by the displaced-surface mesh; X/Y/Z
     are independently evaluated and the vertex shader projects all three
     axes through per-vertex Jacobians. Old documents with a `height` wire load
     a hidden legacy socket mapped to Offset Z `(v-0.5)*2`, so they keep
     rendering without the old primitive node becoming a menu item. The
     Surface Wave composite's Offset drives the Wind Waker water cube.
183. **Task-specific water nodes are editable composites over generalized
     primitives.** `Surface Wave` and `Water Surface` are stored subgraphs
     composed only of Math/Noise/Map range/Mix color/Combine/Split primitives
     and explicit typed Input/Output port nodes; the only task-shaped code left
     is the hidden legacy evaluator for old projects. Add → Composites lists
     built-ins, document composites and New composite (empty). Group wraps
     selected primitives into a stored definition, automatically exposing
     typed boundary ports and reconnecting external wires (material output and
     composite wrappers are excluded to avoid silent nesting); Edit composite
     (button, node Edit badge, double-click) opens the subgraph with a
     breadcrumb, Back, and port primitives in the Add menu. Editing a built-in
     stores an override in `graph.composites`, serialized with the object graph
     and restored by snapshots/projects. The Surface Wave expansion matches the
     closed-form sine formula to 1e-5; the water graph survives snapshot load
     with offset displacement intact.
184. **HDRI can light automatically or be controlled by material nodes; emissive
     materials become world lights.** `world.hdri.lighting` and
     `lighting.environmentIntensity` drive the automatic SH environment
     irradiance. The generalized Environment (HDRI) node exposes Radiance and
     Irradiance outputs sampled from raw SH scaled by `hdri.intensity`,
     independent of the automatic lighting flag and world lighting enabled
     state, so graphs can turn HDRI into colour/emission. A connected Emission
     output is shaded into the surface and also averaged into a point light for
     the rest of the scene, scaled by `lighting.emitterStrength`; the graph
     preview excludes its own emitter. `world-check` verified Environment-node
     emission [1,1,1], `emitters >= 1`, and 37,982 px changed when moving an
     emissive plane in front of the logo with emitter strength 4 vs 0 (with
     ambient/HDRI auto off).
185. **Runtime and Lili plugins consume the same world lighting contract.**
     `runtime/runtime.js` reads the migrated `world` section, loads the HDRI
     manifest asset (Radiance or bitmap) before first render, computes SH once,
     prepares lighting per frame and passes `lighting` + `cameraPos` to the
     WebGL2 backend; `integrations/lilis/renderer.js` does the same for the
     exported game plugin. `integrations/lilis/project-files.js` vendors
     `engine/src/hdr.js` and `engine/src/lighting.js` alongside the runtime
     backend. `world-check`'s runtime lit scene reports `lightingActive` and
     `hdriLoaded` and differs from the unlit twin by 84,955 px; the Lili export
     (56 files) builds and runs with the new modules. Runtime/Lili do not draw
     the HDRI background and still fall back to unlit when lighting is off.

186. **HDRI supports OpenEXR and separates lighting intensity from background
     opacity.** The World HDRI section accepts scanline `.exr` (uncompressed,
     RLE, ZIPS, ZIP via browser/Node `DecompressionStream`), Radiance `.hdr`
     and equirectangular bitmaps; EXR decoding handles HALF/FLOAT/UINT RGB or Y
     channels and downsamples to the 2048x1024 environment budget. Unsupported
     tiled/deep/multipart/PIZ/PXR24/B44/DWA files throw a specific message
     rather than decoding garbage. `world.hdri.lightingIntensity` and
     `world.hdri.backgroundOpacity` are independent fractions (UI shows
     percentages, both allow >100%); the legacy `world.hdri.intensity` aliases
     lighting intensity and old documents migrate to it. Background opacity
     0% hides the sky entirely (0 px difference from the normal viewport
     gradient in Rendered), 50% blends over the gradient (mean delta 83.53,
     exactly half of the full 166.99 sky delta), and 200% brightens the cached
     sky (patch luma 170.54 -> 203.75). Lighting intensity 0% -> 100% changes
     157,465 artwork pixels while changing 0 background pixels; hidden sky
     still lights 157,465 artwork pixels with 0 background difference. EXR
     uploaded through the real World file input decoded at 64x32 and changed
     98.92 % of the Rendered background patch. Shared `decodeHdrEnvironment`
     feeds editor, runtime and Lili; RLE/ZIPS/ZIP/NONE EXR fixtures round-trip
     with max sample error < 3e-8. `world-check` now records 131 assertions.

187. **Scene cameras are records and `scene.camera` is the active mirror.**
     `scene.cameras` (id, name, camera fields) + `activeCameraId` is the
     authored source; migration turns the old singular camera into a `camera`
     record and `scene.camera` is normalized from the active record for legacy
     readers. `state.camera` is an alias to the selected record in
     `state.cameras`, so existing FOV/fit/modal code cannot drift. The editor
     lists every camera with an active badge, Add camera activates a clone,
     selecting activates and records undo, and Delete refuses the last camera
     and reassigns bound clips. Play, exports and the Lili renderer resolve the
     active camera from the records; preview/Play overrides are non-destructive
     copies. Camera records and active id round-trip through scene.json, folder
     projects, bundles and undo; removing a camera was fixed to stop
     `cameraRecords()` from re-adding the removed `state.camera` reference.
188. **Camera animations are deterministic clip data sampled by one pure
     evaluator in editor preview, Play, export and Lili.** `cameraAnimations`
     clips bind to a camera id with duration/loop and keyed position, rotation,
     target (look-at override), fov, warp and orthoHeight tracks over the
     existing easing model. `engine/src/camera-animation.js` samples without
     mutating the base record; loop wraps, one-shot clamps and reports finished.
     Editor preview scrubs/plays through a non-destructive camera override and
     exits preview on authored camera edits; Capture key writes all five
     channels at the playhead. Selecting a camera switches the Timeline to
     camera mode (camera clip list, camera channels, tracks/graph/Delete key)
     and its Add key creates/appends the camera key from the seeded/edited
     pose instead of doing nothing; camera clips are scoped to the selected
     camera so switching cameras never silently edits another camera's clip. `runtime/game.js` advances animations on the
     fixed clock inside fixed steps, renderState interpolates the camera, and
     trigger actions + the public game API add `setCamera`,
     `playCameraAnimation` and `stopCameraAnimation`. Editor Play renders
     through the runtime camera only when the active camera differs or a clip
     is active, so camera navigation during unclipped Play still works;
     authored cameras are never mutated and Stop restores the saved view.
     `camera-animation-check` covers 95 assertions, including runtime trigger
     ordering, one-shot hold, deterministic Play snapshots, and Lili renderer
     camera switching/playback; pixel diffs: camera switch 115,935 px (17.62 %),
     animation mid 70,763 px (10.75 %), animation end 104,372 px (15.86 %),
     Play camera switch 114,514 px (17.40 %).

189. **Timeline key transforms update keys at the playhead for cameras and
     every object kind, not the authored base.** With a camera clip active in
     the Timeline, G/R/S and camera inspector/pinned/lens edits intercept the
     transform and write camera position/rotation/fov/warp keys at the current
     playhead; the authored camera record stays untouched and the preview
     follows the updated key. Camera view G now measures pointer scale at a
     reference point in front of the camera (`modal.grabPivot`), because the
     camera eye itself projects at view z=0 and failed near clipping — the old
     camera G in Camera view moved only ~0.0001 units. `Add key` auto-creates a
     clip when the selected camera or any object (vector, shape/plane, cube,
     voxel) has none; object position/rotation/scale keys remain relative to
     the authored matrix while camera keys are absolute. `camera-animation-check`
     exercises camera G/R/S, inspector key edits, plane auto-create + G +
     inspector key edits, and checks authored matrices stay bit-identical:
     86 assertions pass.

190. **Camera view is entered by explicit double-click, never by selection or
     Timeline preview.** Single-clicking a camera icon in Orbit view (or a
     camera row) selects/activates it and keeps the current view mode. The
     camera animation scrub/play APIs and Timeline camera preview no longer
     call `setViewMode('camera')`; Orbit view stays Orbit and shows the
     selected camera frustum at its keyed preview pose plus a dashed ghost of
     the authored base pose when they differ. Double-clicking the camera icon
     in the world (or its row) enters Camera view. Orbit view draws all camera
     records (selected blue, others gold) with names, picks the nearest icon
     across all cameras, and reports each camera's display matrix/authored
     matrix/screen apex/ghost in `measure().cameraDebug`. In Camera view the
     active frustum is omitted, other cameras and the authored-pose ghost
     remain visible. The camera animation check now runs camera key editing in
     Orbit, verifies single-click stays Orbit, double-click enters Camera view,
     verifies scrub stays Orbit with preview/ghost poses, and covers 95
     assertions.

191. **Selected animated objects and cameras show a persistent motion path
     with a node at every keyframe in Editor mode, and in Rendered mode only
     while the Timeline is open; Rendered mode otherwise removes editor
     overlays.** `drawKeyframeOverlay` now resolves the selected object(s) (or
     the selected/active camera), finds the clip carrying tracks for them, and
     samples a 48-segment trajectory plus every key time. Object paths use the
     document plane for SVG/shape/raster parts and a local 3D reference (centre
     for position, far corner for rotation/scale) for cubes, extrusions and
     voxels, so every object kind gets a path. Camera paths sample
     `sampleCameraAnimation` and trace the eye across all camera tracks. Each
     distinct key time across the target/part scope gets a diamond node; the
     node matching the selected Timeline key is drawn larger with a white fill,
     amber ring and glow and reported as `selected: true` with
     `selectedNodeTime`. `measure().keyframeOverlay` exposes
     `trajectory`, `nodes`, `selectedNodeTime`, and `paths`, while
     `measure().animationPaths` carries all selected paths; Editor mode keeps
     the selected-key box/corner ticks/label (demo-check arm 14 x 59 px and
     corner trajectory still pass), and Rendered mode omits that box so only
     the path and nodes remain. The path overlay runs whenever a selected
     target has a clip in Editor (Timeline open or closed), and in Rendered
     only when the Timeline is open for the selected target. Rendered mode
     skips the world grid, X/Y/Z axis guides, axis origin marker, page/object
     outlines, selection boxes, camera frustums and collision volumes; the
     top-right navigation gizmo remains (it is a navigation control, not a
     scene axis); the underlay still draws the HDRI
     sky/background and camera letterbox mask. `measure().overlayDebug` reports
     each flag (`grid`, `axes`, `axisGizmo`, `pageOutlines`,
     `selectionOutlines`, `cameraObjects`, `collisionOverlays`,
     `animationPaths`). Closing the workbench requests a render so a Rendered
     path disappears immediately (late `setWorkbenchPanel` previously left the
     cached path on screen). Retained overlay cache keys include `renderMode`
     and the selected animation signature. `anim-check` covers a plane path
     (49 trajectory points, 3 nodes, key selection highlights the 0.5 s
     node), editor-closed retention, Rendered cleanup and path-only overlay
     (box null), a cube local-3D path and a camera path (3 nodes, selected key
     highlight), with screenshots `out/anim-check/editor-path.png`,
     `rendered-path.png` and `rendered-clean.png`. `world-check` now compares an
     opaque artwork patch in Editor vs unlit Rendered (0 px difference) while
     asserting the full frame differs (18,860 px, the removed overlays) and
     all `overlayDebug` flags are false.

192. **Animated and video exports honor camera animation clips.** The Export
     Motion select now lists camera clips (`camera:<id>`, labelled `Camera Clip
     · ...`) alongside Play simulation and object clips. A Camera-source export
     preselects the active camera's selected/bound clip and its duration when
     opened or when the source changes; a manual motion choice survives reopen,
     and a stale `camera:` choice is ignored for an Orbit-source export.
     `preferredExportMotion` prioritises camera clips for camera source;
     `exportSource`'s change handler re-syncs motion and range; opening the
     dialog updates the range whenever the default motion changed.
     `exportAnimatedScene` now computes a per-frame camera instead of passing
     one fixed camera: an explicit camera clip samples
     `sampleCameraAnimation(clip, baseCamera, time)` and uses
     `buildCameraObjectCamera(w, h, sampled.camera)`; a clip export with a
     Camera source layers the active camera's selected clip; Play simulation
     uses `playGame.renderState(alpha).camera`; and the frame camera goes to
     both `session.renderFrame(frameCamera, background)` and
     `renderExportCanvas({ camera: frameCamera })`. The result reports
     `cameraClipId`, and `motion` is `camera:<id>` for explicit camera motion.
     Measured in `video-check`: a 1 s Camera Sweep clip exported as a 5-frame
     160x90 PNG sequence at 5 fps gives first/last MAE 41.012, frame 0 matches
     the authored camera still at MAE 0; an object-clip export with the same
     camera source reports `cameraClipId: cameraAnimation1`; the same clip as a
     10-frame 128x72 WebM is 16,721 bytes VP9 and decoded frames at 0 and 0.8 s
     differ by MAE 45.99 with duration 1 s. Existing clipA export remains
     MAE 2.311 / still MAE 0.

193. **Attachments are scene document data resolved by one shared deterministic
     solver.** The schema gained the optional `attachments` section (13 optional
     sections total with `input` and `cameraShots`): `{ id, name, enabled, child:{kind,id,anchor},
     parent:{kind,id,anchor}, local:{position,rotation,scale},
     follow:{positionLag,rotationLag,lookAt:{localPoint}} }`, where child and
     parent each reference an object or camera id. `engine/src/attachments.js`
     is zero-dependency and pure: it resolves a topological parent-first order,
     skips disabled/invalid entries and cycles, composes
     `parentWorld * local`, supports a parent-space look-at orientation, and
     returns resolved matrices plus follow state. `parent-local` conversion
     uses `inverse(parentWorld) * childWorld`, so detaching can preserve the
     child's exact world pose. Editor state/history/load/new-project/delete all
     carry attachments; `attachTarget(child, parent, options)`,
     `detachTarget(child, {keepWorld})`, `updateAttachment(child, patch)` and
     `attachments()`/`attachmentState()` are exposed on `window.__scene3d`.
     Editor Play and the scene editor resolve attached objects/cameras through
     the same solver for display/picking/framing, while Play and Lili read the
     runtime-solved matrices (no double application). The runtime resolves
     attachments after physics, updates the character heading in the shared
     collision core (`rotation.y = atan2(-inputX, -inputZ)` degrees, local -Z
     front), and includes follow state in snapshots so equal-input runs are
     bit-identical. Lili's renderer resolves the same attachments (seeded from
     the authored scene before level entities load), its physics plugin writes
     the heading back through Lili entity rotation, and `attachments.js` is in
     `SETPIECE_VENDOR_FILES`. Editor inspector rows author parent, offset
     position/rotation/scale, position/rotation lag, look-at local point and
     Detach; G/R/S and inspector edits on an attached child update the
     attachment local offset instead of its authored fallback matrix, and
     cancel/undo restore it. Cycle creation is rejected. First-pass anchors are
     object/camera roots (`anchor: "root"`); named SVG part attach points are
     reserved by the schema for a later pass. `attachment-check` has 59
     assertions covering schema normalization, rigid/lookAt/topological/cycle
     math, parent-local round-trips, editor UI/API/modal/detach/undo/scene.json,
     editor Play, runtime determinism/dynamic `setAttachments`, and the demo.
194. **Follow lag smooths the parent's translation and rotation independently,
     then composes the local rig; position responds near-instantly while the
     orbit yaw lags without losing the subject.** Each fixed step decomposes the
     parent matrix, smooths its position with `1 - exp(-dt / positionLag)` and
     its rotation quaternion with `1 - exp(-dt / rotationLag)` (slerp, shortest
     path), and composes the local offset/look-at against that effective parent.
     This is why a third-person camera tracks player translation immediately
     but swings its orbit around the player with delay, keeping the player
     framed: smoothing the already-composed eye/rotation separately snapped the
     eye to the new side while the aim still pointed away and threw the player
     off-screen. First state snaps to the authored pose (`dt = 0`) so Play does
     not fly in; smoothing state lives only in runtime/Play, never scene.json.
     The parent-follow mode is measured in `attachment-check` on a custom
     runtime scene after a 100-unit/90° parent jump: 0.1 s position residual
     3.567 units (~96 % caught) while rotation residual is 57.13° (~36 %
     turned); after ~1.1 s residuals are 0.106 units / 0.61°. Runtime camera aim
     dot stays 0.9999 during the lag and early eye z stays 176.37 on the old
     side before settling. The slice demo now uses the locked-direction camera
     rig instead (invariant 196) so movement stays camera-relative under a
     fixed view; its attached boom still keeps the player framed (aim dot 0.9999,
     boom 220.15 units). Editor Play and the Lili exported project produce
     identical attached camera matrices (clamped <1e-3) and Lili frame parity
     SSIM 0.9991 / MAE 0.1281. Explicit camera animation still overrides an
     attached camera while running; attachment state resumes when the clip
     stops. Destroying Play restores the authored camera/view and leaves
     attachment data intact.
195. **Large meshes need real homogeneous near clipping, and face-camera
     billboards must not gate the retained path.** Two bugs surfaced when the
     demo camera moved inside the floor cube footprint. (a) The retained
     WebGL2 vertex shaders rejected any vertex with `view.z < near` by emitting
     a clip-space corner; when the camera stood inside the 400-unit floor cube,
     floor vertices behind the camera made the top face vanish and exposed the
     far side strip. All four programs now emit linear homogeneous clip depth
     with `w = view.z` (orthographic keeps `w = 1`) and let the GPU clip
     triangles crossing the near plane; the CPU material oracle clips an
     epsilon in front of `camera.near` because `projectView` returns NaN for
     `z <= near`, which had silently dropped every near-clipped triangle and
     painted the wrong cube face through the missing floor top. (b)
     `compositeProblemRects` treated a billboard-camera card crossing the floor
     plane as an intersecting-plane pair, dumping the whole Play demo to the
     CPU fallback (`glReason: "intersect"`). Face-camera cards are render-time
     billboards, not world planes; they now skip that per-pixel gate and rely
     on priority/depth painter order. `demo-check` stays on retained WebGL2 at
     60 FPS with the attached camera, `gpu-raster`/`gpu-parity`/`runtime-check`
     remain green, and `world-check`'s unlit artwork patch stays 0 px diff.

196. **Input actions are one plain snapshot; movement is resolved in an authored
     frame; Lux-Pad lives behind a browser adapter and a locked camera turns only
     on an explicit action.** `engine/src/input.js` normalizes the optional
     `input` section (`movementFrame: world|camera|character`, actions and
     keyboard/controller bindings) and merges keyboard held state with
     controller actions into semantic `{x right, y forward}`/boolean values; Lux
     y-down is inverted. `movementFromActions` resolves world axes, camera ground
     basis or character facing; diagonals clamp to length 1. `input-check` has 52
     assertions: W+D normalizes to `(0.707,0.707)`, camera-frame up/back maps to
     forward/opposite, character-facing follows entity yaw, and a synthetic
     standard Xbox gamepad through the vendored Lux-Pad 0.2.0 bundle reads left
     stick `(0.8,-0.6 -> x 0.8, y -0.6)`, A -> jump, RB -> rotateCamera, applies
     the 0.12 radial deadzone (0.03/0.02 noise -> 0), saves/resets a profile,
     and merges with keyboard. `app/input/lux-pad-input.js` is the only editor
     code touching Gamepads; it samples once per rAF and passes only
     `input.padActions`; `runtime/game.js` never sees a Gamepad. Exported Lili
     projects vendor the adapter + Lux-Pad bundle + notices, declare
     `lux-pad@0.2.0`, and sample it in a priority-20 input plugin.
     Attachments gain `follow.rotationMode: 'parent'|'locked'`; in locked mode
     the solver smooths only parent translation (positionLag) and uses a runtime
     locked yaw for offset/look-at, so player turning does not spin the camera.
     `engine/src/camera-rig.js` holds the deterministic toggle/cycle state:
     this engine's camera matrix has local +X = screen right and +Z = look
     direction (`lookAt x = up × forward`), so for a -Z-facing camera screen
     right is world -X. `movementBasisFromYaw(0).right = [-1,0,0]`; the earlier
     `forward × up` order mirrored A/D and was corrected. A visual right turn
     is `baseYaw + stepDegrees` (looking -Z turns to world -X, the old screen
     right); logical movement switches immediately while visual yaw eases with
     smoothstep over `transition` seconds (0.16 s demo: +20.87° after 3 steps,
     exactly +90° settled). Input lock, Play and Lili share the same action
     snapshot and rig state. `Demo` authors `movementFrame:'camera'`,
     move=leftStick+WASD/arrows, jump=A+Space, rotateCamera=RB+E, 90° toggle;
     `E` turns to the world -X view and back without moving the player, `W`
     then moves -X (the new forward), `S` moves toward the camera (+X side).
     The camera never follows player facing; rotationLag applies only to parent
     follow mode (default).
197. **One easing registry drives every keyed animation and transition; timeline
     segments show their timing glyph and duplicate-time keys stack as an instant
     change.** `engine/src/easing.js` preserves legacy `linear/step/easeIn/
     easeOut/easeInOut` bit-identically while adding 34 standard presets
     (sine/quad/cubic/quart/quint/expo/circ/back/elastic/bounce in/out/inOut),
     deterministic `cubic-bezier(x1,y1,x2,y2)` and `steps(count,start|end)`.
     Object/part tracks, camera tracks, camera shots and state-machine blends all
     call `evaluateEasing`; legacy strings, new presets and object specs
     round-trip through scene.json. Reference `cubic-bezier(.4,0,.2,1)` at 0.5 =
     0.775561; steps/specs/curves/clamps are covered by `easing-check` (29
     assertions). Timeline graph lines sample the actual easing and draw a
     per-segment mini timing glyph (color-coded by kind) at segment midpoints so
     timing is visible even for constant or stepped values. Selecting a key
     opens Easing + curve preview in the side panel: preset select, editable
     cubic-bezier handles, steps count/start-end; edits are one undo step.
     Duplicate-time keys draw a vertical instant connector and stack their
     diamonds ±6 px vertically; `timelineGraphLayout()` reports
     `easingSegments` and `instantKeys`. Runtime and Lili state-machine blends
     consume the transition's easing (exposed as `stateMachineBlendWeight`);
     camera shot enter/exit use the same registry.
198. **Reveal camera shots are a deterministic enter -> play -> exit controller
     that returns to the default camera's live pose, and the editor previews them
     through the same path.** `cameraShots` is the optional scene section
     (`cameraId`, `animationId`, `enter/exit {duration,easing}`, `play
     {start,speed,loop,duration}`, optional `returnTo`, `lockInput`).
     `engine/src/camera-shot.js` blends camera poses with quaternion slerp (no
     Euler flips), samples the reveal camera's clip, captures its exact ending
     pose, then glides to `defaultPose` evaluated every fixed step (so an
     attached/moving default camera is met where it is); starting another shot
     or calling stop begins from the currently presented pose. Camera-shot
     input lock freezes actions in `runtime/game.js` and the Lili physics plugin
     while still advancing camera state. Stage triggers, timeline events and
     public APIs expose `playCameraShot`/`stopCameraShot`; renderer/game API
     events report start/phase/end (cameraShotStart, Phase, End). Editor camera
     inspector's Reveal shot block creates/edits shots (animation, enter/exit
     duration+easing, return target, lock input) and Preview runs a deterministic
     non-destructive viewport preview (`previewCameraShot(...,{auto:false})` +
     `advanceCameraShotPreview`). `camera-shot-check` (35 assertions) verifies
     schema fallbacks, enter midpoint easing, clip sampling (mid-play eye
     [1.96,116.26,191.87]), live default return, interruption/stop, lock input,
     deterministic snapshots, inspector authoring/undo/scene.json, preview
     phases/restored view mode and Play trigger execution. Lili exports vendor
     `camera-shot.js`; an exported Lili renderer plays the same reveal shot in
     fixed steps and matches editor Play camera matrices (<1e-2) while
     preserving frame parity SSIM 0.9991 / MAE 0.1281.
199. **Timeline events fire on fixed-step clip crossings, survive loop wraps
     deterministically, and sequential zero-gap events stack with an instant
     connector.** Animation and camera clips carry optional `events`:
     `{id,name,time,duration,action,endAction?}`. `engine/src/timeline-events.js`
     fires point/start crossings in `(previous, next]` (t=0 included on clip
     start/restart), splits loop wraps into `[prev,duration]` then `[0,next]`,
     emits endAction when an interval end is crossed, and sorts candidates by
     (time, list order, start-before-end). Trackers are keyed by clip
     playback session or machine state epoch so restarts/loops fire again while
     equal-input runs stay bit-identical; runtime snapshots retain the last 64
     fired events. Actions reuse the trigger executor (emit, camera shots,
     camera animations, level/spawn, animation parameter/trigger) in editor
     Play, Lili renderer + game API, and runtime. Timeline shows an Events lane
     above value tracks: blocks are assigned greedy rows, so overlapping or
     touching events stack vertically (an event ending exactly when the next
     starts is placed in the next row) and an orange diamond connector marks the
     instant handoff; dragging an event near another's end/start snaps to an
     exact handoff. Duplicate-time keys use the same instant-marker rule.
     Side-panel controls add/delete/edit name/time/duration/action, are
     undoable and serialize to scene.json; layout reports `eventBlocks` and
     `instantEventPairs`. `timeline-event-check` (29 assertions) covers
     normalization/clamping/round-trip, point/interval/end/loop-wrap ordering,
     once-per-loop firing, runtime action dispatch (camera shot, animation
     parameter, emit), restart sessions, event lane stacking (rows 0/1, y 28/48,
     instant pair A->B at x 114), drag-snap to 0.8 forming B->D, UI edit/undo,
     add/delete and scene.json round-trip. `lilis-check` verifies a walk-clip
     event fires in both editor Play and the exported Lili game.

200. **Render priority 0 lets geometry depth decide visibility; retained WebGL2
     depth-tests across objects within a priority group.** The slice demo's
     actor and door priorities (1 and 2) made the player always paint over the
     railing/floor regardless of distance; every demo object now authors
     `renderPriority: 0`. `runtime/backend-webgl2.js` accepts an opt-in
     `depthTest` used by `app/scene-gl2.js`: objects are drawn in priority
     groups (depth buffer cleared at each group boundary so higher priority
     still overrides depth), solid meshes write depth, and textured quads
     depth-test read-only (`gl.depthMask(false)`) so coplanar SVG part quads do
     not z-fight and cut seams through the character. `gl.depthMask(true)` is
     set before every depth clear: `gl.clear` honours the mask, and leaving it
     false skipped the clear and let the previous frame's depth reject newly
     exposed pixels when the camera followed a jump. The legacy CPU compositor
     treats cube/voxel entries as ray/box intersections and includes
     face-camera billboards in its per-pixel depth rects. `tools/depth-check.mjs`
     measures actor leg pixels: in front 2219 (CPU) / 2386 (WebGL2); behind the
     railing 60 / 631 (WebGL2 sees the legs through the railing's windows);
     from below the floor 0 orange, 61 brown and 75 antialias-fringe blue on
     both backends, with WebGL2 retained and no fallback. It also raises the
     Jump head key to -40 user units (outside the 40x44 viewBox), plays the
     clip and measures 1338 skin pixels in the retained WebGL2 frame, proving
     the elevated part is whole rather than clipped at the old container.
     Editor overlays have a persisted **Outlines through geometry** setting
     (`setpiece-xray-outlines`); off it hides page/selection outlines, triggers
     and camera wireframes whose screen-centre ray is occluded by a nearer or
     higher-priority entry.


201. **Voxel Studio edits sparse palette volumes immutably and supports cubes,
     slabs and slopes of four heights.** `engine/src/voxel-shapes.js` defines
     canonical +X wedge geometry rotated into +X/-X/+Z/-Z, bottom/top slabs
     and heights 1/4..1 in compact `s` cell codes; `normalizeVoxelVolume`
     preserves them through scene migration/save/load. `engine/src/voxel.js`
     keeps the exact cube-only face-culling path (672-face railing unchanged)
     and adds partial-shape meshing, convex face-raycast hits (including
     misses through a slab's empty upper half), and `collision.js` half-box /
     stair-strip colliders (slab landing measured at half height). The pure
     editor module `engine/src/voxel-edit.js` supplies brushes, box/sphere/
     cylinder/line shapes, wand/box selections, fill/replace/delete/copy/cut/
     paste/stack/rotate/flip transforms, palette add/recolour, face overrides
     and `voxelVolumeDigest`. Volumes are always replaced, never mutated, so
     the scene-gl2 identity cache, CPU WeakMap voxel cache and CPU render key
     invalidate together; history keys include the full digest so recolour
     edits with identical cell counts undo correctly. Placing outside the grid
     auto-grows and post-multiplies the object matrix by `localOffset` from
     `growVoxelVolume`, preserving every existing voxel's world position (and
     Trim preserves it while shrinking). The scene editor's Edit mouse tool
     enters `app/editor/voxel-studio.js` on a voxel hit (or via the inspector's
     Edit Voxel button): isolation hides all other objects and scene guides,
     four toolbox tabs own brush/shape/select/paint gestures (the redundant
     sphere-brush Sculpt tab was removed), right-drag orbits, overlays draw
     bounds/cells/selection/mirror planes, and Done/Esc
     restores the prior camera/selection plus inspector dismissal state. The
     sidebar Add row is one dropdown plus one Add button: `Image…` is an option
     and `Voxel` is a category containing `From file…` and `Blank`; Blank
     creates an empty 8×8×8 volume and opens the studio directly. Empty/sparse
     volumes use a virtual bottom-grid/entry-face hit in the studio so the
     first block can be placed without a starter cube, while scene picking and
     the engine raycast stay exact. The browser check has 134 assertions and
     covers this Add flow, blank placement, inspector re-entry and the earlier
     railing/shape/clipboard/undo suite.
     `tools/voxel-edit-check.mjs` has 315 assertions including the world-AABB
     compensation, one-step brush-drag undo, slab/slope placement, mirror,
     shapes, sphere brush raise/erase, eyedropper, clipboard/stack, retained WebGL2 isolation and
     scene snapshot round-trip; a 4,368-cell mixed volume meshes in ~30 ms.
     Limitation: mesh rebuild is full-volume (no dirty chunks yet), cells hold
     one block shape each, and text commands are intentionally replaced by
     toolbar/tool gestures.


202. **Object rows have a real context menu, voxel fills can target chosen
     walls, and large voxel edits avoid rebuilding everything on every event.**
     Every object row (including vector-part rows) opens a right-click menu
     regardless of mouse mode: Edit Voxel for voxel objects (the reliable
     route to an empty voxel), Rename, Duplicate (Ctrl/Cmd+D), Hide/Show and
     Delete (Del); Duplicate/Delete act on the current selection, share
     immutable voxel/document data, preserve group order and record one undo
     step. The inspector also exposes Edit Voxel. Studio Fill has Solid, All
     walls and Selected walls (six −X/+X/−Y/+Y/−Z/+Z toggles); pure
     `selectionFillCells` deduplicates face unions and caps work at 262k
     cells. Performance work: dense Uint8Array occupancy + numeric padded keys
     + cached shape fans + per-volume WeakMap mesh caches + direct packed
     interleaved voxel buffers (`uploadPackedMesh`) cut dense 60k-cell meshing
     from 117.9 ms to 10.2 ms and sparse 30k-cell/180k-face meshing from
     289.5 ms to 73.1 ms; shared-cell numeric sparse edits avoid the previous
     string-Map clone/sort, brush moves coalesce to one interpolated edit per
     rAF, palette DOM only rebuilds when palette content changes, and stats
     skip per-move work. `tools/voxel-edit-check.mjs` has 315 assertions
     including the context menu, wall fills and 16³ edit timing; remaining
     limit is whole-volume (not yet chunked) remesh on 100k+ face volumes.


203. **World-view right-click mirrors the object-list menu and adds a cascading
     Add object submenu; high-block voxel levels render greedily and edit
     incrementally.** Right-clicking a viewport object picks through the active
     backend with the same click-through rules as a left click and shows the
     object-list context menu (Edit Voxel, Rename, Duplicate, Hide/Show,
     Delete); empty world right-click offers Add object only. Picking for this
     menu is exact: the retained bounds fallback is used only for shape planes,
     never for voxels/SVGs with click-through, so empty pixels inside a large
     voxel bounding box still offer Add object only. Camera rows and visible
     camera icons open Make active / Rename / Duplicate / Delete (plus Add
     object in world view). Add object is world-view only and is built from the
     sidebar Add dropdown's live options (`Assets`, `Primitives`, `Image…`,
     `Voxel > From file…/Blank`), opening a viewport-clamped submenu beside the
     item that stays open while the pointer moves into it and dispatches the
     same add action. For voxel performance: all-cube volumes ≥1024 cells are
     greedily merged (test level 20,268 faces → 7,508 full/7,777 chunk quads),
     split into 32³ chunk meshes cached by base-token edit metadata,
     concatenated into one retained GPU buffer/draw call, and only
     dirty/adjacent chunks are rebuilt (a 73,728-cell solid probe paints with 1
     of 9 chunks rebuilt). Raycasts binary-search sorted cells; mesh caches are
     bounded LRUs; history digest is a compact inline hash; small edits
     binary-search/splice sorted cells; brush drags coalesce to one edit per
     animation frame. A fast unlit shader and voxel backface culling were tried
     and reverted to keep the previously proven standard colour mesh path;
     `uploadVoxelPacked` falls back if an older backend module lacks the packed
     upload method, and the dev server sends no-store cache headers. Measured
     on the 67,629-cell operator test level under SwiftShader WebGL2: 60 FPS
     continuous and 59.5 FPS orbit (was 30.7 FPS), studio edit frame ~35 ms
     (was ~129 ms). `tools/voxel-edit-check.mjs` has 315 assertions covering the
     world/camera menus, empty-space bounds picking, chunk signatures/metadata,
     9-chunk single-draw rendering and incremental rebuild count; limits are
     mixed-shape full rebuilds, combined-buffer re-upload on edit and
     auto-grow/paste full invalidation.

204. **Voxel boundary controls pick a wall side, and a per-object Walls first
     toggle swaps wall/block ray priority.** Voxel Studio's topbar has
     Boundary Inside / Outside / None (default Inside) and a Walls first toggle
     (default off). The mode only creates a boundary hit when the camera ray
     misses every occupied cell, unless Walls first is enabled: with it off,
     block hits/empty raycasts win and walls are used only in empty space; with
     it on, a camera-facing boundary wall wins even when occupied blocks lie
     along the ray (a None mode still disables walls and falls through to the
     block ray). Inside targets the ~3 far boundary walls whose inward faces
     look at the camera (the ray's AABB exit face) and places/selects the
     boundary cell just inside the grid without growing the volume; Outside
     targets the ~3 near walls whose outward faces look at the camera (the ray's
     entry face) and places/selects one cell outside the grid, which auto-grows
     and re-centres the volume as usual. None returns no virtual boundary hit
     while occupied cell faces stay targetable. Both `boundaryMode` and
     `boundaryWallsFirst` are normalized in scene-schema, stored per voxel object
     in `scene.json` (legacy projects default to inside/off), included in the
     undo snapshot key, and restored when loading a project or re-entering the
     studio. `tools/voxel-edit-check.mjs` (315 assertions) verifies ~3 inside
     faces and inside placement without dimension growth, outside placement with
     one-axis growth and position compensation, None blocking boundary hits while
     occupied faces still select, Walls first overriding a block hit and turning
     off again, mode-change undo, and save/load restoration of both fields.

205. **A project has a Files viewer/editor, and project-local scripts share one
     host across editor Play and exported Lili projects without removing the
     external `user-plugin.js` seam.** `Project > Files…` opens a modal that
     lists real project-directory files through `listFiles()` on FSA/OPFS/IDB
     (or referenced assets/scripts plus a virtual `scene.json` for URL, bundle
     and static projects). It previews SVG/PNG/JPEG/WebP/GIF/AVIF/BMP images
     (SVG has a Source toggle), pretty-printed JSON and text/code, and a hex
     dump for binaries; `.js`/`.mjs` files under `scripts/` are editable with
     Save, Revert, New script and Set as entry, writing through the project
     backend or the in-memory bundle map. `scene.json` gains an optional
     `scripts: { entry, apiVersion: 1 }` section (relative path normalized,
     traversal/absolute/URL entries rejected); script files stay in the project
     filesystem, are included in saves, ZIP bundles, scene snapshots and Lili
     exports, and the scripts section participates in undo history. The shared
     `runtime/script-host.js` exposes `createRuntimeGameApi` over
     `runtime/game.js` and `createScriptHost` (factories `createScript`,
     `createUserPlugin` or default; hooks `mount`/`tick`/`unmount`). Editor Play
     mounts the entry after `createGame`, registers a fixed-step hook so ticks
     run inside `stepFixed` after physics/animation/events, bridges game events
     (`triggerenter`, `trigger-event`, timeline events, camera events) to
     `api.on`, contains errors into the Play status/badge, and unmounts/removes
     hooks on Stop. `app/script-loader.js` loads modules from FSA/OPFS/IDB,
     imported bundle bytes or a URL scene through blob URLs, rewriting relative
     ESM imports recursively and rejecting bare-package or escaping imports.
     Lili export keeps the external scripting seam: with no script entry it
     emits the existing default `user-plugin.js`; with an entry it emits an
     adapter `createUserPlugin(api)` that imports the project script, so a
     developer can edit the script, replace the adapter, or still treat the
     exported project as ordinary Lili code. `api.log`/`logs` and `setOpacity`
     exist in both APIs. `tools/files-script-check.mjs` (50 assertions) covers
     schema/generator normalization, runtime host event/tick/unmount behavior,
     SVG preview and source view, New script/edit/filter/save, relative-import
     script execution in editor Play (`player.x = 10` after 5 fixed steps,
     entity visibility change), Stop restoration, OPFS save/reopen, scene.json
     preview, ZIP bundle round-trip, and the exported Lili project running the
     identical script to the same player position and visibility. Limits:
     one entry module per project (helpers are relative imports), scripts tick
     synchronously and are not awaited if async, script source edits are saved
     files rather than scene undo entries (entry selection is undoable), and
     trusted project scripts run without a sandbox.

206. **The Files dialog is also a project file manager with syntax-highlighted
     code editing.** The header places **Import file** to the left of **New
     script**. Importing (file input, multiple files) sends `.js`/`.mjs` to a
     unique `scripts/<name>.js` (auto-setting the entry when none exists) and
     every other file to `assets/<name>`; `state.extraFiles` holds imports for
     static/bundle projects while open projects write straight to the backend,
     and serialization/export includes them. Right-clicking a file row opens a
     context menu with Open, Rename (F2), Duplicate, Download, Set as entry for
     non-entry scripts, and Delete. Rename uses an inline row input; scripts
     must remain `.js`/`.mjs` under `scripts/`, renaming the entry updates
     `scripts.entry`, renaming a script rewrites matching relative import/export
     specifiers in other scripts, renaming a referenced asset rewrites
     `asset.src`/`path` and manifest output, and existing targets are rejected. Duplicate uses
     `<stem>-copy` with collision numbering; Download saves the raw bytes;
     Delete confirms, removes scripts and clears the entry if needed, removes
     unreferenced assets, and refuses to delete an asset still referenced by
     scene objects/HDRI. Syntax highlighting is a dependency-free tokenizer
     (JS/GLSL keywords, strings, comments, numbers, calls; JSON keys; markup
     tags/attributes; CSS selectors/properties) rendered in a read-only `<pre>`
     or behind a transparent-text `<textarea>` overlay with synchronized
     scroll, Tab inserts two spaces and Enter keeps indentation; sources over
     300 KB fall back to plain escaped text. `tools/files-script-check.mjs`
     now covers the file menu, inline rename, entry/asset rename, collision and
     referenced-delete guards, Import file (text, PNG preview, script), Duplicate
     and confirmed Delete, SVG/JS syntax tokens, imported-file persistence in
     OPFS and ZIP round-trips, and the same editor-Play/Lili script parity.

207. **The site root is a real homepage, not a redirect.** `index.html` at the
     repository root is the web entry point; `tools/build-pages.mjs` copies it
     to the Pages artifact root and `tools/serve.mjs` serves it at `/` (opening
     the homepage when no `--no-open` is passed) while `/app` still redirects to
     the scene editor and `/play`/`/demo` keep their redirects. The page uses
     the editor's dark palette (`#0d0e10` background, `#141518` panels, `#5b8cff`
     accent), links directly to the Scene Editor, Play Demo, Part Editor, 2D
     Viewer and GitHub, and lists three concise highlights under the hero
     actions: Inkscape-compatible/Blender-inspired with its own workflow (not a
     clone of either program), entirely in the browser with GPU-backed editing
     targeting 60+ FPS, and Voxel Studio (pixel-art import, palette painting,
     cube/slab/slope blocks, per-face boundaries). It shows a tabbed preview
     panel built from real
     screenshots in `app/home/` (`scene-editor.webp`, `play-demo.webp`,
     `part-editor.webp`, `2d-viewer.webp`, 1440x900, 206 KB total). The preview
     tabs swap the image and the Open target, support Arrow/Home/End keyboard
     navigation, and preload the inactive images; the four workspace cards
     repeat the destinations. Responsive rules stack the hero at 980 px, wrap
     the header navigation and keep all links visible on one row at 390 px
     without horizontal overflow, and stack the cards to one column. The page
     uses only inline CSS/JS and no new runtime dependency. `tools/home-check.mjs`
     (32 assertions) runs the Pages build, verifies the copied root, both
     redirects and preview files, starts `tools/serve.mjs` on an ephemeral port,
     checks `/` and `/app`, drives all four preview tabs and keyboard switching,
     validates desktop/mobile layout geometry, and captures
     `out/home-check/home.png` and `home-mobile.png`.

208. **The homepage footer links to a Setpiece AI Disclosure page.** The footer
     adds an `AI Disclosure` link to `/ai-disclosure/`, matching the reference
     site's footer placement. `ai-disclosure/index.html` reuses the homepage's
     dark palette, header, footer and grid backdrop, with a `Disclosure`
     eyebrow, `AI Disclosure` heading, a lead crediting **Deepsand** and
     **DeepSeek Flash**, two cards describing their roles (sandboxed
     development environment; code generation, debugging, documentation and
     website implementation), and a callout stating that AI-assisted changes
     were reviewed and published by the repository maintainer and that
     Setpiece is independent and not affiliated with Inkscape. The page uses
     only Setpiece copy — no Cult of the Lamb / Remote Play Enhanced / Massive
     Monster / Devolver Digital text. `tools/build-pages.mjs` publishes the
     `ai-disclosure` directory, and `tools/serve.mjs` maps both `/ai-disclosure`
     and `/ai-disclosure/` to its `index.html`. The footer link appears on the
     homepage and disclosure page, with `aria-current="page"` on the latter.
     `tools/home-check.mjs` (32 assertions) verifies the copied page, credits,
     absence of reference-site copy, footer navigation from the homepage,
     shared header/footer, two-column desktop cards and one-column mobile
     layout; screenshots are `out/home-check/ai-disclosure.png` and
     `ai-disclosure-mobile.png`.

209. **Voxel Studio has one consistent tool model: no redundant Sculpt tab,
   drag-sized shapes with corners or center origins, a real brush speed slider
   and size inputs, working live ghost previews, additive/subtractive
   multi-selection, and configured bounds.** The five-tab toolbox became four:
   Brush, Shapes, Select, Paint. The Sculpt tab/panel/state/API were removed
   because the sphere brush with Place/Erase already covers raise/lower. Brush
   has separate Placement (`Automatic` / `Only while moving` /
   `Single per click`) and Speed controls; the redundant Single-cell brush
   shape is gone, so Cube at size 0 is the default single-cell brush. The
   Speed slider runs from 5% to 200% and sits beside a number input accepting
   arbitrary 0.1–10000% values, including values between or beyond slider
   steps. Speed controls only stationary Automatic pouring on a quadratic curve
   anchored at 100% = 12 stamps/s:
   `strokeCellsPerSecond(speed) = min(1200, 12 * (speed/100)^2)`, so 5% is
   0.03 stamps/s (one stamp every ~33 s, far below the old linear 0.6/s and
   solving the "5% still too fast" report), 25% = 0.75/s, 50% = 3/s,
   200% = 48/s, and high numeric values cap at 1200 stamps/s. Automatic
   advances a frame-delta budget capped against tab-switch jumps. Single-cell
   cube Place (radius 0) and Erase/Paint continue stamping live geometry while
   held (building a column or digging deeper); multi-cell Place uses the
   self-hit timer in invariant 222. Pointer movement is never throttled by
   Speed in either Automatic or Only while moving: each pointermove resamples
   the actual screen ray from the previous pointer position in <=3 px steps
   (up to 128 samples), raycasts every sample, and immediately stamps a block
   on every new target face/cell, even several faces inside one fast mouse
   move. A click without movement stamps exactly one block at the clicked face
   in every placement mode: Only while moving and Single stop there, while
   single-cell Automatic keeps pouring after motion stops. A 1.5 px movement
   threshold ignores hand jitter so a click never sprays extra blocks. Single
   per click never adds cells while dragging, while still showing the moving
   preview.
   Speed is visibly disabled for Only while moving and Single per click because
   those modes never use it. Both Brush Size and Paint Size sliders have numeric inputs
   accepting 0–32 while the slider stays 0–16, so exact sizes beyond the
   slider still work. Shapes no longer mix
   click-click boxes with one-click cylinders or fixed radius/height inputs:
   every shape (box, sphere, cylinder, line) is a press-drag-release gesture,
   and a From selector chooses Corners (two opposite corners) or Center
   (stretch symmetrically from the clicked cell). Box solid/hollow/walls and
   cylinder X/Y/Z axis controls remain shape-specific. `sphereBoundsCells` and
   `cylinderBoundsCells` fill the inclusive drag bounds; line centers mirror the
   dragged endpoint around the clicked cell. The overlay preview was rewritten
   from per-cell wireframes capped at 160 to a depth-sorted translucent ghost
   solid built from exposed faces (falling back to the drag bounds above 1024
   cells), with live updates during shape/select drags and scene3d exposing
   view-depth projection for face ordering. Selection box drags are live;
   Shift/Ctrl adds a box or wand region and Alt subtracts; a multi selection
   stores `kind: 'multi'` with a `regions` array and all
   selection/clipboard/fill/transform commands operate on the union, drawing
   every region on the overlay. A topbar `Bounds…` button opens a settings
   popover for manual Size XYZ, Minimum size XYZ, and Auto-grow. Minimum size is
   a floor for manual resizing and Trim; manual resizing uses
   `resizeVoxelVolume`, which re-centres the grid, re-keys faces, refuses to cut
   off existing cells, and compensates the object matrix to keep voxel world
   positions fixed. With Auto-grow off the volume is fixed: Outside boundary
   and Trim are disabled, brush/shape/paste previews and edits clip through
   `clipVoxelCellsToBounds`, stack/transform refuse out-of-bounds results, and
   scene3d's `applyVoxelVolumeResult` rejects dimension growth unless the
   operation is an explicit resize. Manual resizing also has per-axis
   `Keep side fixed` anchors (`-X` / `Center` / `+X`, and Y/Z equivalents):
   `-X` keeps the negative plane fixed while the positive side grows or shrinks
   (`shift 0`, matrix compensated by `(new-old)/2`), `+X` keeps the positive
   plane fixed (`shift new-old`, matrix compensated by `(old-new)/2`), and
   Center moves both sides equally. Empty volumes compensate the matrix too so
   the chosen fixed plane stays in world space, and an anchored shrink that
   would cut off content on the fixed side is refused. `autoGrow` (default
   true), `minDimensions` (default `[1,1,1]`) and `boundsAnchors` (default
   `['center','center','center']`) are normalized in scene-schema, saved on
   voxel object records in `scene.json`, included in the history snapshot key,
   measured, and restored by undo/redo. Undo/redo shortcuts still run while a
   panel select/slider/input has focus. `tools/voxel-edit-check.mjs` has 304
   assertions and passes, covering all eight shape/origin drag combos,
   Automatic hold/Only-while-moving/Single-per-click placement, exactly-one
   click placement with jitter filtering, unthrottled multi-face movement at 5%
   speed, stationary-only speed scaling at the doubled 12 stamps/s baseline,
   disabled Speed controls outside Automatic, speed slider/input and brush/paint
   size inputs, fixed-bounds clipping, manual bounds
   resize/minimum/anchors/undo/redo, infinite-wall inside/outside strokes and
   its persisted toggle, 4096-cell edit-bound growth and chunk-key safety,
   schema defaults, multi-select add/subtract, sphere brush shape, and screenshots `out/voxel-edit-check/shape-drag.png`,
   `brush-preview.png`, `placement-single.png`, `placement-moving.png`,
   `multi-select.png`, `bounds-settings.png`, `bounds-anchors.png`,
   `infinite-walls.png` and `studio.png`.

210. **Voxel Studio owns the viewport's framing shortcuts while active.**
    The scene-level keyboard handler let unhandled keys fall through: `Home`
    ran `fitScene()` on the whole scene and `G`/`R`/`S` started modal transforms
    on hidden artwork, while double-clicking to place reset the orbit target to
    the origin and fit the whole scene, leaving the edited voxel a tiny speck
    that the 12x zoom ceiling could not bring back. While `voxelStudio.active()`
    the global handler now calls the studio handler and returns regardless of
    whether it consumed the key, except `Home` which calls
    `frameVoxelStudioObject` on the active volume; the canvas `dblclick` does the
    same reframe instead of `fitScene()`. Wheel zoom, orbit and pan remain live.
    `tools/voxel-edit-check.mjs` asserts wheel zoom still changes zoom, `G` does
    not create a modal, `Home` restores the studio camera's target/distance/zoom,
    and double-click reframes the voxel rather than the scene.

211. **Infinite walls keep a stroke on the boundary wall it started on, past
   the bounds and behind other walls — never on a solid face.** Bounds settings
   has an `Infinite walls` checkbox (`#voxel-bounds-infinite-walls`) and the
   topbar has a synced `Infinite` quick toggle (`#voxel-infinite-walls`), both
   default on, persisted as `infiniteWalls` on the voxel object, normalized in
   scene-schema, included in the history digest, measured and restored by
   undo/redo. Toggling only Infinite preserves Auto-grow, Minimum and anchors
   because `setBoundsSettings` now treats omitted fields as unchanged instead
   of rebuilding their defaults. When it is on, a stroke that starts on a
   **boundary wall** (`hit.empty && hit.boundaryFace`) captures that wall's
   plane in world space through `voxelPlaneAnchorAt`:
   `{ point, normal, axis, outward, kind: 'boundary', mode }`. The anchor is
   world-space so auto-grow's matrix compensation cannot drag the drawing
   plane along with the grid; `voxelInfinitePlaneHitAtEvent` transforms it
   back through the current object matrix, intersects the pointer ray with
   that infinite plane, and deliberately ignores occupied blocks and every
   other boundary wall. A stroke started on a solid (non-wall) face never gets
   a plane anchor: every pointer sample raycasts the actual occupied surface
   under the cursor. Previously `voxelPlaneAnchorAt` also anchored solid faces,
   so painting on a non-wall surface locked the brush target to the started
   face's axis plane and it stayed stuck until Infinite walls was switched
   off. Target layers follow the started face: boundary `inside` keeps the cell
   just inside the plane (`line - (outward > 0 ? 1 : 0)`), boundary `outside`
   takes the cell just outside it (`outward > 0 ? line : line - 1`). Lateral
   cell indices are unclamped, so placing there grows the volume when auto-grow
   is on and clips through `clipVoxelCellsToBounds` when fixed. A stationary
   Automatic hold still raycasts live geometry so pouring can build outward.
   With the toggle off the finite-wall behaviour returns.
   `tools/voxel-edit-check.mjs` proves inside and outside boundary strokes grow
   laterally while the started wall axis stays fixed, that painting on solid
   faces while moving follows the hovered surface and its normal instead of
   reporting a locked infinite plane hit, that switching Infinite walls off
   stops the same drag from leaving the finite volume, and that undo restores
   the toggle and syncs both toggles both ways.

212. **GitHub Pages deploys version every relative module URL.** Pages serves
   static files with `Cache-Control: max-age=600`, and ES modules are cached by
   URL independently of the HTML entry point. A deploy could therefore keep
   serving an old `scene3d.js` or `voxel-studio.js` for up to ten minutes even
   after the page was reloaded, which made a just-deployed Voxel Studio feature
   look absent. `tools/build-pages.mjs` now appends `?v=<GITHUB_SHA>` (first ten
   characters; timestamp fallback for local builds) to every relative JS
   `import`/`from` specifier and every HTML module `<script src>`. Only the
   copied `_site` artifact is rewritten; the zero-build server and tests load
   the unversioned sources.

213. **Voxel editing allows 4096 cells per axis, not 512.** Infinite-wall
    strokes could grow dimensions quickly (a grazing ray on the locked plane
    lands hundreds of cells away) and then hit the old `MAX_EDIT_DIMENSION = 512`
    cap: `growVoxelVolume` threw "voxel volume exceeds 512^3 edit bounds" out of
    the pointermove handler and the stroke appeared to stop expanding. The limit
    is now 4096, backed by the existing sparse cell storage: `packKey` already
    covers integer coordinates in [-4096, 4095], and `voxelChunkKey` now uses a
    4096 stride (`cx + cy*4096 + cz*4096^2`) instead of a 64 stride that would
    collide at cx=64 / cy=1 on volumes wider than 2048. `scene-schema`
    min-dimension normalization and the Bounds inputs/clamps all use the shared
    `MAX_EDIT_DIMENSION` constant (inputs max=4096). `applyBrushCenters` catches
    an edit-bounds failure and reports it through the badge instead of throwing
    out of the pointer handler. `tools/voxel-edit-check.mjs` places sparse cells
    at -600 and +600 (dimensions 1201, meshed with 2 voxels), verifies >4096
    growth is rejected, checks chunk-key uniqueness, and asserts the Bounds
    width input advertises max 4096.

214. **HTML control layers always paint above the stacked world canvases.**
    The world layers are `#view` z0, `#water-view`/`#gl-view`/`#gpu-view` z1 and
    `#overlay-view` z2. Several editor controls (`.inspector-stack`, `.zoom`,
    `.badge`, `.modal-hud`, `.drop-overlay`) had no explicit z-index and sat at
    auto, so in retained WebGL2/WebGPU or overlay modes the viewport objects
    painted over the inspector/HUD ("sometimes the world viewport objects
    overlap the HTML GUI"). The layer contract is now explicit: canvas layers
    max at 2, then drop-overlay 3, axis-gizmo 4, workbench 5, zoom 6, FPS meter
    7, badge 8, modal HUD 9, inspector stack 10, settings popover 12, Voxel
    Studio 24, toolbar/mouse-modes/sidebar-toggle 30, export backdrop 60, files
    backdrop 70, context menu 90, graph fullscreen 100. The runtime HUD also has
    z-index 10 above its canvas. `tools/renderer-check.mjs` asserts every HTML
    control layer's computed z-index is greater than the max canvas z-index (2)
    while retained WebGL2 and `#overlay-view` are both visible; its
    `webgl2.png` shows the inspector glass panel above the scene.

215. **Safari compatibility: one isolated world-layer wrapper, prefixed
    backdrop filters and no BigInt literals in the static module graph.** A
    Safari user reported the left panel and other controls completely
    unresponsive. Three Safari-specific causes were removed:
    - The five world canvases now live inside `.world-layers`
      (`position:absolute; inset:0` with explicit top/right/bottom/left,
      `overflow:hidden`, `isolation:isolate`, `translateZ(0)`), while `main` is
      also `isolation:isolate`. This keeps composited WebGL/WebGPU canvases and
      their pointer hit testing inside the viewport box on WebKit; the wrapper
      inherits `viewportEl` drag/drop via `canvas.closest('main')`.
    - `engine/src/webm.js` used BigInt literals (`1n`, `0xffn`) and numeric
      separators, which make Safari below 14 fail to parse `scene3d.js`'s whole
      static module graph (leaving static HTML panels visible but dead). The
      EBML size/vint writer now uses safe Number arithmetic, and numeric
      separators were removed from static engine/app modules. Safari WebKit also
      gets the plain `{alpha:false}` 2D context instead of `desynchronized:true`,
      falls back to a plain context if options fail, prefers WebGL2 for Auto
      instead of its young WebGPU implementation, and keeps `-webkit-user-drag:
      none` on inputs plus `draggable=false` on rename inputs and outliner
      eye/disclosure controls inside draggable rows.
    - Every `backdrop-filter` has a matching `-webkit-backdrop-filter`; the
      sidebar is a flex column with `.sidebar-content { flex:1 1 auto; min-height:0 }`
      instead of a percentage height inside a flex item; the canvas stack uses
      explicit top/right/bottom/left alongside `inset`.
    A dismissible `#boot-error` banner plus `nomodule` fallback is shown when a
    script fails to load or throws before startup, so an older browser reports
    the problem instead of appearing frozen. `tools/renderer-check.mjs` asserts
    the `.world-layers` isolation/overflow wrapper, `#view` pointer-events
    auto, and the hidden boot banner, while `video-check` still passes after the
    WebM muxer rewrite.

216. **Voxel outlines are an editor-only screen-space mask with four modes.**
     `Outlines` lives in the Voxel Studio `View…` popover (alongside Boundary,
     Walls first and Infinite walls) and in the voxel inspector's Outline row. It offers `off`, `edges` ("Plane edges", default),
     `regions` ("Color / ID regions") and `blocks` ("Every block"), persisted as
     `setpiece-voxel-outline-mode`. Region mode keeps differently coloured or
     differently block-ID-typed neighbouring cells separate instead of
     outlining the whole flat plane or every block; its masks are the 4096 /
     8192 / 16384 triangle bits and 32768..262144 local-side bits.
     - Voxel geometry writes texture UVs, barycentric UVs at float offsets 12-13
       and a per-triangle outline mask at offset 11; cube faces carry a grid bit
       plus local cell coordinates, non-greedy cube faces carry the four local
       cell-side flags, partial shapes carry triangle perimeter masks, and greedy
       quads compute their four side flags from occupancy so coplanar colour
       changes do not become outlines. Greedy rectangles with a mixed side
       (part real plane edge, part flat continuation) are split at every
       boundary/region status transition before masking, so merged rectangle
       borders never draw lines across a large flat plane (invariant 219). A
       uniform 4x4x4 cube marks exactly 96 outer face sides (12 cube edges, 4
       cells each, 2 adjacent faces); a 12^3
       uniform greedy cube has 6 quads and 24 edge bits, while a 12^3
       checkerboard greedy cube has 864 quads but still only 288 edge bits (12
       edges x 12 segments x 2 faces). The packed WebGL2 voxel mesh is 16 floats
       per vertex (position, normal, texture UV, colour+mask, barycentric, tile,
       flags); attribute meshes keep `colors` alpha=1 plus separate `barys`,
       `uvs`, `tileIndices`, `flags` and `edgeMasks`.
     - The color mesh fragment shader computes pixel distance to the selected
       edges with `fwidth`: `blocks` draws every cell boundary via the
       continuous local coordinate, `edges` draws only plane boundaries (and
       uses the continuous cell-side flags for cube faces so adjacent cell
       quads do not produce derivative glitches). The outline colour switches
       between near-black and near-white by the **final sampled/tinted pixel
       luminance** (`0.16` threshold), so glazed terracotta, grass and other
       mid/dark textures keep the same dark outline instead of flickering white
       per pixel, while truly dark blocks still get a light outline. CPU
       previously read the vertex colour before sampling with a `0.42`
       threshold, so dark textures outlined differently on CPU and GPU; both
       paths now choose the colour after texture sampling. `engine/src/raster/material.js`
       mirrors the same masks, cell coordinates and contrast rule for the CPU
       oracle; the browser check compares CPU on/off screenshots as well as
       WebGL2.
     - Complex model quads carry compile-time outline metadata (`noOutline`,
       `outlineSuppress`, `edgeBounds`). `splitCoplanarModelQuads` first cuts
       axis-aligned quads at coplanar neighbours' edge coordinates so partial
       overlaps (the lower stair slab side ending under the upper step) produce
       exact shared edges instead of one large rectangle whose whole edge stayed
       outlined; it also splits overlapping panels on beds/signs/banners/
       campfires (e.g. stairs 12->15, campfire 54->67 quads). `decorateModelQuads`
       then suppresses coplanar edges shared by touching model elements (stairs'
       back face no longer draws a mid-height box seam; chest body/lid front
       merges at y=9/16), marks duplicate overlay faces (grass side overlay) and
       fire-texture quads (`fire_0`, `soul_campfire_fire`, ...) as
       `noOutline`. `modelHasFullCubeGeometry` detects models that still fill a
       full cube even though they need quads (grass_block, glazed terracotta);
       the grouped mesher then uses cube-style face culling and neighbour
       plane-continuation, so adjacent grass/glazed tops and stacked full-cube
       models do not draw per-cell rectangular outlines in `edges` mode while
       `regions` and `blocks` keep ID/block boundaries. Model quad masks keep
       the barycentric triangle-edge layout (triangle A corners 0,2,1; triangle
       B 2,3,1) instead of the old all-perimeter `MODEL_QUAD_MASK_A/B`.
       Rotated model normals previously rotated around the block centre
       (`[0,0,2]` on a 90-degree stair variant); `rotateNormal` now rotates
       around origin 0. Partials still test only full-cube/full-cube-geometry
       neighbours for plane continuation (stacked/adjacent partial models can
       show a cell-boundary line). The browser check composites the stacked
       viewport canvases in the same render frame, because a headless page
       screenshot can lose the desynchronized `#view` underlay behind
       translucent blocks.
     - Visibility is gated in `sceneEntriesForCamera`: outlines show only in
       the scene editor's `Editor` style (and therefore in Voxel Studio's
       Editor mode), are always hidden in `Rendered` style, Play and every
       export path. The old `Show in Rendered mode` checkbox and its
       `setpiece-voxel-outlines-rendered` preference were removed;
       `setVoxelOutlinesInRendered` remains a compatibility no-op returning
       false. Changing the mode requests a render and the CPU cache key includes
       the outline mode; the retained WebGL2 mesh itself stays cached and only
       uniforms change. `tools/voxel-edit-check.mjs` (315 assertions) drives the
       real `View…` popover controls, asserts default `edges`, option order
       `off|edges|regions|blocks`, region/boundary/rendered behaviour, and
       screenshot pixel differences (`outline-off/edges/regions/blocks.png`,
       `outline-cpu-*.png`, `outline-editor-*.png`, `outline-rendered-*.png`),
       the saved preferences and that Rendered mode produces the same pixels
       even when the removed toggle API is called.

217. **Voxel palettes hold block type IDs or arbitrary flat colours, and
     textures come from a bundled pack or user-uploaded project packs.**
     - Palette entries stay strings. `#rrggbb` is a textureless colour block and
       is never coerced into a block ID; everything else (for example
       `minecraft:oak_planks`) is a block type ID. `engine/src/voxel-blocks.js`
       normalises palette values, block definitions (`name`, fallback `color`,
       per-face `textures`, optional per-face `tints`, `packId`, `license`) and
       pack manifests. Scene schema `voxel.blockTypes` and `voxel.packs` store
       the definitions; old hex palettes migrate unchanged. `voxel-edit.js`
       palette/place/paint/replace/copy/stack paths accept block IDs while
       keeping arbitrary colour values.
     - The bundled default pack is Invictus Vanilla (`CC BY-NC-SA 4.0`, by
       Shoeboxam, derived from Soar49's public-domain Soartex textures). It is
       checked into `app/voxel-blocks/invictus/` with `LICENSE`,
       `LICENSE_CC_BY_NC_SA.md`, `PACK_README.md` and a manifest of 1206 blocks
       / 924 referenced texture files. `engine/src/voxel-pack.js` parses Java packs
       (blockstates, model parents, face textures, lang) and Bedrock packs
       (`textures/blocks`, `terrain_texture.json`), strips a wrapping folder and
       exposes every block PNG as a block even when its blockstate/model is
       missing. `tools/build-voxel-block-pack.mjs` regenerates the bundled
       manifest from a resource-pack checkout and refuses to write an empty
       catalogue.
     - `app/editor/voxel-pack-import.js` unzips a `.zip`/`.mcpack`/`.mcaddon`
       in the browser, stores every referenced texture/model/blockstate file
       under `voxel-packs/packN/...` in `state.extraFiles`, records the pack in
       `state.voxel.packs`, and exposes its blocks through the Voxel Studio
       library/filter/search UI. `serializeSceneDocument` writes every one of
       those pack files into project snapshots, exported bundles and folder
       projects through `saveProject` (FSA/OPFS/IndexedDB), and marks the
       project dirty so the normal autosave/debounce picks it up; a pack upload
       is therefore a real project file, not an in-memory-only overlay.
       `applySceneDocument` and `loadProjectIntoEditor` reload folder
       `voxel-packs/` files and snapshot/bundle files so a clean reopened
       project restores the pack, block types and textures. `voxel-blocks-check`
       saves a custom pack project to OPFS, walks the project directory to
       confirm `scene.json` plus the pack blockstate/model/texture files were
       written, clears the editor, reopens that OPFS project and checks the
       block and texture refs returned. Block library thumbnails use the same
       refs. Importing or restoring a layer
       runs `recompileLayerBlockTypes()`: every cached block definition whose
       ID exists in the layer stack is recompiled, so a texture-only overlay
       pack (like Ashen, whose archive supplies textures/overrides but few base
       models) updates blocks already used in the open scene instead of only
       blocks painted after the import. The synthetic overlay-pack check proves
       an already-used stone block swaps to `voxel-packs/.../stone.png` and
       repaints magenta.
     - Textured rendering: `buildVoxelBlockTable` resolves each palette entry
       once per frame into flat fallback colour, six face tile indices and
       optional tint arrays. The mesher emits 16-float vertices (position 0-2,
       normal 3-5, texture UV 6-7, colour+mask 8-11, barycentric 12-13, tile
       14, flags 15; flags bit 1 = textured, bit 2 = translucent candidate, bit
       4 = grayscale biome tint). Cube face UVs follow Minecraft orientation:
       every side face uses `v = +y` (upright grass/side strips on front, back,
       right and left; u mirrors correctly per face view), the top face uses
       `v = -z` so its image top points north, and the bottom uses `v = +z`. `app/voxel-textures.js` decodes textures,
       resamples all layers to a common power-of-two size (capped at 256),
       flips Y to match v=0 at the bottom, records average colour and chroma,
       and packs a `sampler2DArray` with NEAREST/REPEAT; WebGL2 uploads it once
       per texture-set version and CPU `renderMaterialMesh` samples the same
       flipped layer bytes. Animated strips keep every square frame in
       `layer.frames`; `advanceVoxelTextureAnimation(set, timeMs)` swaps
       `layer.data` at `frameMs = 80`, WebGL2 uploads only changed layers with
       `texSubImage3D` (same set version), and a timer loop in `scene3d` ticks
       and repaints while an object with the `animations` rule enabled has
       animated layers. Layer sizing uses the square frame size rather than the
       full strip height (water_flow 128x4096 / lava_flow 128x8192 / portal
       64x1600 would otherwise force every layer to the 256 px cap and upload
       16x the frame pixels). Flowing fluid cells sample the `*_flow` texture,
       and fluids whose still strip is static (Invictus lava_still) use the
       animated flow layer even for source cells. `setVoxelAnimationTime(ms,
       { pause })`, `setVoxelAnimationPaused`, `setVoxelAnimationPlaying`,
       `playVoxelAnimation` / `pauseVoxelAnimation` / `stopVoxelAnimation` and
       `voxelAnimationState()` expose playing/paused/stopped state; the visible
       campfire check and `voxel-minecraft-check` verify `fire_0` (30 frames),
       `soul_campfire_fire` (8 frames), `nether_portal` (25 frames), water_still
       (64 frames), lava_flow/water_flow and campfire/portal repaint.
       **Biome tinting is intentionally off until terrain generation supplies
       real biomes, except for colours authored by a model's `tintindex` and
       the Minecraft water render tint.**
       Model-compiled `tintindex` faces keep their fixed tint (`blockTintForId`:
       grass top `#79c05a`, foliage `#77ab2f`, water `#3f76e4`), so grayscale
       Ashen and Invictus grass tops/overlays still paint green. Water,
       flowing water and bubble column fallback models also carry the fixed
       `#3f76e4` water tint (the same constant the Java water layer uses), so
       Invictus's grayscale `water_still` / `water_flow` strips render blue
       instead of gray. Everything else without a model `tintindex` renders
       its raw texture or colour: untinted model faces, legacy face-texture
       definitions, other synthetic fallback cubes and resource-pack manifests
       get no automatic biome-tint fallback. The
       pack parser no longer writes `defaultBlockTints`, and `buildVoxelBlockTable`
       ignores legacy/explicit tint maps until terrain generation returns.
       This was verified against the actual Ashen 16x v1.18.1 archive (download
       kept in `/tmp`, never committed): `grass_block_side.png` averages
       `[73,67,48]` at 0.116 chroma, `dirt.png` `[80,63,53]`, while
       `grass_block_top.png` and `grass_block_side_overlay.png` are grayscale
       (0.001 chroma) and carry `tintindex: 0` in `grass_block.json`. The side
       and bottom stay raw brown dirt/green fringe while only the tinted top
       and overlay take the grass tint; `voxel-blocks-check` pins the muted
       model fixture (tintindex top non-null, untinted side/bottom/overlay
       null) and the legacy fallback check (no tint without tintindex). Texture
       version, block table and palette length are in mesh/cache keys;
       appending a palette entry keeps untouched chunk meshes, while a
       texture-set version change rebuilds them.
     - The Voxel Studio library renders the full filtered catalogue (all 1206
       Invictus entries when no search or pack filter is active) inside one
       scrolling grid. Each swatch button is a square through its own
       `padding-bottom: 100%` box with an absolutely positioned thumbnail,
       rather than button `aspect-ratio` or a padded child (both collapsed row
       height in WebKit and overlapped every thumbnail while shrinking the
       scrollbar to a sliver); the check asserts every entry exists, row 2
       starts at least 2 px below row 1's bottom and scrolling reaches the last
       block.
     - Measured by `tools/voxel-blocks-check.mjs` (79 assertions): bundled pack
       1206 blocks / 924 referenced texture files, Java and Bedrock parser
       probes, block-ID schema round-trip, tint/skip-colour rules, UV
       orientation on every cube face, full-list scrolling/non-overlap, custom
       pack upload, project-file save to OPFS and reopen, snapshot reload,
       model compilation and transparent grouping (218), greedy outline
       splitting plus full top/bottom/side area coverage, overlay outline masks,
       same-model grass culling (2x2x2 grass = 40 faces, not 80), chunked
       full-cube grass overlay geometry (finite corners, greedy side overlays
       merged after base faces), CPU/WebGL2 parity on the grass cube, the
       chunked grass slab and uploaded pack, and a live 12x3x12
       model/transparency gallery (runs, bed, bell, stairs, fence, door,
       trapdoor, torch, chest, signs, banner, heads, pot, conduit, glass, water,
       leaves, captured in Rendered style without editor grid/outlines):
       gallery MAE 3.59 / 2.79 % >48 on content pixels; grass cube parity MAE
       3.14 / 0.044 %, 24x6x24 chunked grass MAE 0.89 / 0.075 %, uploaded custom
       pack MAE 4.19 / 0.26 %. The
       colour field still uses the browser's native colour input (an app-wide
       HSV picker + eyedropper is the next UI pass), runtime/Lili voxel
       rendering still ignores block textures, and UVs for arbitrary partial
       shapes stretch one tile across each face instead of using world-scale
       tiling.

218. **Voxel blocks compile from layered Java model data, block-entity shapes
     are synthesised, and transparent blocks render in per-block meshes.**
     - `engine/src/voxel-models.js` is a clean-room Minecraft Java model
       compiler over ordered layers: base vanilla (`app/voxel-blocks/base/`,
       1105 states, 2242 models, 1083 fallback textures, `NOTICE.md`),
       bundled Invictus (`app/voxel-blocks/invictus/data.json`, 324 states,
       1284 models, 1024 texture refs including entity textures), then uploaded
       project packs. It handles blockstate variants and multipart selection,
       parent chains, `#alias` (and alias values written without `#`), element
       and model x/y/z rotations, `rescale`, face UV rotation, `uvlock`, face
       `cullface`, `tintindex`, and the full-cube fast path. 1105 of 1112 block
       IDs compile: 392 full cubes and 713 complex models; the only failures
       are the six invisible placeholders (`air`, `barrier`, `light`,
       `structure_void`, `void_air`, `cave_air`) and one orphan Invictus model
       (`smooth_quartz_slab_top`). 23 blocks still use the particle-texture
       fallback cube (water/lava, shulker boxes, portals, moving piston, bubble
       column); all named shape failures (rails, beds, bells, stairs, fences,
       doors, trapdoors, torches, chests, signs, banners, heads, pots, conduit,
       campfires) have geometry.
     - Multipart defaults must describe the unmentioned state. Connection
       booleans (`north/east/south/west`) default to `false` (fence/iron-bar
       post only), walls default `up=true` and sides `none`, redstone wire
       defaults `none` (dot); campfires default `lit=true` while furnaces and
       lamps stay `lit=false`. Using the first allowed condition value
       connected every fence to all four sides and gave walls no post.
     - Block-entity-like blocks have synthetic models built from their own
       atlases: beds keep the full two-block head/foot/leg model length using
       the colour's `entity/bed/<colour>` texture — the anchor cell holds the
       head half and the foot extends one cell toward -Z (a 1:1 compressed bed
       read as the wrong structure); doors stack a lower and upper half into a
       two-block-tall door from the anchor cell (lower in the cell, upper one
       cell above), taking the first layer whose state resolves both halves
       because Invictus omits some `*_door_top` models while its textures still
       override the faces; chests use the body/lid/latch UV unwrap from
       `entity/chest/{normal,trapped,ender}` with an exact seam at y=9/16 (the
       reference boxes overlap one pixel and z-fight in a merged mesh; hidden
       body-top, lid-bottom and latch-back faces are omitted, which removed the
       speckled seam on the ender chest); anvils (`anvil`, `chipped_anvil`,
       `damaged_anvil`) skip the built-in Invictus layer and use the readable
       vanilla base template/textures (Invictus's anvil base averages 30/255
       with transparent damaged-top edges and read as a dark wireframe lump;
       uploaded packs still override it);
       bells append a bell body (posts/bar frames only exist in the block
       model) using the bell textures; signs build board/post/chain
       silhouettes from matching wood planks; banners use the colour's wool;
       skulls/heads use the standard 8x8x8 head cube mapped to the skeleton
       (64x32), wither, zombie (64x64), creeper and Steve entity skins;
       decorated pots are a two-box pot; conduit is a centred small cube.
       Textures are parsed from `block/` and the needed `entity/` folders, and
       uploaded packs persist only those entity textures they supply.
     - Animated Java textures (`water_still`, `lava_still`, `fire_0`,
       `campfire_fire`, portals) are vertical frame strips; the texture packer
       keeps every square frame (instead of squashing the strip into one layer)
       and plays them at 80 ms/frame. Water's grayscale strip is multiplied by
       the fixed `#3f76e4` water render tint (not a biome colour), matching the
       Java water layer and the Invictus grayscale strip; lava keeps its raw
       orange strip. The frame crop still feeds the average-colour/chroma
       statistics used for fallback colour selection.
     - **Transparent grouping is per block ID and separated from opaque.**
       `voxelRequiresGroups` routes any volume containing a non-opaque block or
       a non-cube model through `voxelMeshGroups`; all-opaque full-cube volumes
       keep the fast path. Opaque cells form one `opaque` group; every
       non-opaque block value gets its own group tagged `cutout` or
       `translucent`. Groups draw opaque -> cutout -> translucent, with
       translucent groups sorted far-to-near by centroid; retained WebGL2 sets
       translucent depth writes off and blending on, opaque/cutout depth writes
       on; the CPU grouped rasteriser shares one depth target with the same
       order. Cube face culling keeps an opaque face behind a transparent
       neighbour (that face is what you see through glass/water), removes a
       transparent face against an opaque neighbour, merges faces between the
       same transparent block ID, and keeps both faces between different
       transparent IDs. This removes the "see through the whole mesh" holes
       while preserving normal face culling. Model faces lying exactly on a
       cell boundary and facing a full opaque neighbour are culled by their
       transformed normal/positions, fixing z-fighting where bed/stairs/rail
       bottoms sat coplanar with the floor.
     - `tools/voxel-blocks-check.mjs` (79 assertions) covers the compiler
       shapes (rails, two-block beds in two colours, two-block doors, bells,
       stairs, fences, seam-clean chests, anvils and top variants, signs,
       banners, conduit, campfires, pots, heads, heavy core), multipart defaults, boundary culling, transparent per-block
       grouping, animated strip cropping, fixed blue water tint, and live gallery
       CPU/WebGL2 parity. Limits: multi-block door/bed extension is visual
       only — the voxel cell/collider footprint stays the anchor cell and a
       separate adjacent opaque cell can intersect the extension; fences,
       walls and gates connect through the Minecraft rule pass (invariant 226),
       while glass panes and redstone wire still keep one default state;
       slabs/stairs keep one default state, double chests are not assembled,
       signs carry a blank planks face, banners are plain wool without
       patterns, and frames ignore per-texture `.mcmeta` timing (fixed 80 ms).

219. **Greedy rectangle borders are not plane edges, and split pieces must be
     counted.** All-cube volumes with at least 1024 cells greedy-merge coplanar
     same-colour cube faces into maximal rectangles. The old greedy outline
     mask marked the entire perimeter of each merged rectangle, so a large
     plain orange building showed black seams across flat surfaces that never
     appeared on smaller volumes (the greedy threshold was the scale
     dependency). `greedyQuadOutlineQuads` in `engine/src/voxel.js` scans each
     rectangle side per unit cell, splits the rectangle at every transition in
     geometry-edge or region-edge status (internal cut sides emit no outline
     bit), and lets only actual plane boundaries keep geometry bits. Splitting
     emits more quads than the original merged rectangles, so `quadCount` (and
     `vertexCount = quadCount * 6`) must add `outlined.length`, not 1; the old
     pre-split count under-allocated the typed attribute arrays and silently
     dropped every piece past the original count, leaving whole holes in large
     stepped terrain slabs and missing bottom faces on 40x40 plate probes. The
     40x40 floor with a 10x10 hole and a two-colour split now yields 0 interior
     geometry edges, 4 region-only colour-boundary edges, and exact surface
     coverage 1500 top / 1500 bottom / 200 side; a uniform 12^3 cube still
     yields exactly 6 greedy quads, so the merge saving remains.
     `tools/voxel-blocks-check.mjs` pins the outline counts and surface areas,
     and the large-orange editor probe confirms flat decks outline only their
     real perimeter, holes and steps.

220. **An overlay face must keep the base face's outline mask, not paint over
     it.** Duplicate coplanar overlay quads (grass `grass_block_side_overlay`,
     etc.) are drawn after their base side quad at the same depth. Marking them
     `noOutline` stopped double outlines, but the overlay's green fringe was
     then drawn with mask 0 after the base quad had mixed its outline into the
     edge pixels, so the fringe visibly covered and broke the black cell
     outline. `decorateModelQuads` now leaves overlay quads with a normal
     outline mask (copying the base quad's `outlineSuppress` bits without
     joining the active coplanar suppression set, so the base outline is not
     suppressed); transparent texels are discarded before the shader outline
     pass, so only the opaque fringe repaints the line and the result matches
     the base outline. Fire quads remain `noOutline`. `voxel-blocks-check`
     asserts the four grass overlay quads keep `edgeBounds` and `noOutline` is
     absent; the live Ashen close-up shows a crisp black box edge over the
     green fringe.

221. **Smooth brush is a Y-up heightmap blur, not a sphere of edits.**
     Voxel Studio's Brush mode select has `Place / Erase / Paint / Apply block /
     Smooth`; Smooth uses the existing Size slider as its horizontal radius
     (minimum 1 cell), Placement/Speed for stamp cadence, mirroring for stamp
     centres, and one undo entry per stroke. `engine/src/voxel-edit.js`
     `smoothVoxelCells(volume, center, { radius, iterations: 4 })` samples the
     highest occupied cell in every column inside the circular footprint
     `dx² + dz² <= (R + 0.5)²`, then applies 4 deterministic 3x3 Gaussian
     passes (centre weight 4, orthogonal 2, diagonal 1) to those heights.
     Columns with no cells are ignored (floating structures are not filled
     from air); each changed column keeps its own top block colour/shape when
     raised or trimmed; flat terrain is a byte-identical no-op and averages
     cannot grow or shrink the volume. A 9x9 step cliff at heights 2/5 becomes
     a 2/3/4/5 ramp with far columns unchanged and top colours preserved.
     During a drag, stamps are spaced by half the radius and capped at 24 per
     pointer sample so large brushes stay responsive. The hover preview shows
     only the top surface cells in the footprint (cyan), not a 3D ghost sphere
     that buries the terrain. `voxel-edit-check` (315 assertions) covers the
     pure ramp/flat/determinism/no-resize checks, the real mode select, HUD
     hint, preview, click smoothing and one-step undo.

222. **A Place stroke ignores its own newly created cells for a configurable
     timer (`Ignore (ms)`).** Sphere (and any radius > 0) Place stamps raycast
     the surface under the cursor; without a delay the first placed dome
     becomes the nearest target on the next Automatic tick, each new stamp
     climbs toward the camera, and a stationary sculpt turns into a long
     tendril. `placeVoxelCells` returns the coordinates it newly occupied (not
     replacements/shape changes). For a `stroke.mode === 'place'` stamp with
     `radius > 0`, `applyBrushCenters` records those keys in
     `stroke.ownCells`/`stroke.recentCells` with `state.selfIgnoreMs` (default
     350 ms) and refreshes the timer for the whole recent set on every new
     stamp; auto-grow shifts both sets with the other stroke coordinates.
     `strokeRecentOptions` passes an ignore set to `voxelRaycast` (option
     `ignore`, supported as a Set of `"x,y,z"` keys or a predicate) via the
     scene host's `voxelHitAt(event, object, options)`. While the pointer moves
     continuously the whole stroke `ownCells` set stays ignored, so a slow
     drag still passes over earlier dabs; after pausing for the configured
     delay the cells become targetable again, letting a moving stroke double
     back and stack on a placed dome. Stationary Automatic uses the same
     timer: within the delay its target stays on the original surface and
     produces one dome; once the delay expires it can climb/stack on its own
     cells (so a 1500 ms setting holds one dome for 780 ms while the 350 ms
     default stacks after expiry). Setting `selfIgnoreMs` to **0 disables the
     entire self-hit delay** and restores immediate live retargeting. The
     brush panel has an `Ignore (ms)` row with a 0..1000 slider (step 25) and a
     0..10000 numeric input (`#voxel-self-ignore`, `#voxel-self-ignore-input`),
     persisted in localStorage key `setpiece-voxel-self-ignore-ms`; programmatic
     `voxelStudioSetOptions({ selfIgnoreMs })` and
     `voxelStudioState().brush.selfIgnoreMs` expose the same value. Single-cell
     Cube (radius 0) remains exempt so its live column pour still works;
     Paint/Erase/Apply/Smooth keep live raycasts. `voxel-edit-check`
     (315 assertions) pins the controls/persistence, a 1500 ms no-climb hold,
     default-delay expiry stacking, moving pass-over, timer-expiry double-back
     and one-step undo.

223. **Large voxel edits stay interactive: lean greedy meshing, adaptive
     chunks, zero-shift reuse and coalesced edit chains.** A radius-8 sphere
     stamp used to stall frames because small volumes rebuilt one greedy mesh
     and large volumes remeshed every chunk; profile samples showed
     `voxelChunkMeshPacked` and GC dominating, with `voxelMeshResource` taking
     100+ ms on a resize. Four measured changes:
     - **Chunk sizes adapt to volume size** (`voxelChunkSizeForDims`: longest
       side <=16 -> 8³, <=32 -> 16³, otherwise 32³), so a compact 20³ build
       still gets multiple incrementally editable chunks.
     - **Greedy meshing uses dense face-plane rasters** instead of Maps of
       string keys, entry sorting and used Sets. Cells are visited from the
       already sorted chunk/full cell list, merge keys are small palette
       integers (per-face render/tint computed once per palette entry, not per
       cell), `planeGrid` is a shared Int32Array cleared as rectangles consume
       cells, and `planeEntries` only lists exposed face slots. `voxelChunkMeshPacked`
       also applies the invariant-219 rectangular outline splitter, so chunked
       volumes do not outline merged rectangle borders either. Warm-node
       measurements on the 20k-cell terrain volume: one 32³ chunk ~1.5-3.4 ms
       (was ~12-15 ms), eight chunks ~12-16 ms (was ~105 ms); the 3k-cell
       radius-8 sphere full mesh is ~6.5 ms (was ~18.6 ms). `voxelMeshResource`
       now records `voxelMeshMs`, `voxelUploadMs`, `lastBuildMs` and
       `lastRenderMs` in `scene-gl2.measure()`.
     - **Zero-shift auto-grow reuses chunks.** `growVoxelVolume` can add empty
       rows only on the max side (shift all zero), leaving every existing cell
       coordinate unchanged. `placeVoxelCells` now marks `all` only when the
       reindex shift is nonzero; a zero-shift resize carries touched/added
       cells incrementally, and `scene-gl2` re-centres unchanged cached chunk
       vertex positions by `(oldDims - newDims) / 2 * cellSize` instead of
       remeshing them. The browser probe grows a 20×6×20 floor to 20×9×20,
       rebuilds 1 of 4 chunks, and matches the CPU render at MAE 0.03 /
       0.01 % over 12.
     - **Multiple edits between frames chain.** `recordEditInfo` stores a
       `previous` link to the base volume's edit info (bounded at 16 hops so a
       long stroke cannot retain every intermediate dirty-cell list);
       `collectVoxelEditChain` walks back to the cached mesh token and unions
       every intermediate dirty cell, so multiple pointermove stamps before
       one animation frame update the touched chunks once instead of forcing a
       full rebuild.
     Also: large brush drags space target centers by half the brush radius
     (`placeStrokeMovement`, radius 0/1 stay exact), `uniqueCells` uses an
     exact integer key instead of `"x,y,z"` strings, and `voxel-edit-check` has
     315 assertions including chunk floor outline/area coverage and zero-shift
     chunk reuse + CPU parity.

224. **A large brush ghost keeps the brush's shape instead of collapsing to a
     cube.** `drawPreviewGhost` used to fall back to one bounding box when a
     cell ghost exceeded 1024 cells or 2400 exposed faces, so at radius 6 the
     sphere brush (1189 cells) suddenly previewed as a cube (reported "around
     7ish"). `voxel-studio.js` now derives a `previewShape` descriptor for large
     brushes (`LARGE_PREVIEW_RADIUS`: sphere 6, cube 5, cylinder 5, diamond 8;
     large paint spheres from radius 6) and draws an analytic ghost in the same
     translucent fill/stroke style: a 12×8 UV sphere, 16-segment capped
     cylinder (respecting the brush axis), octahedron for diamond, and box for
     cube. `computePreviewCells` returns `[]` for those shapes, avoiding
     thousands of preview cell objects per hover; `voxelStudioState()` exposes
     `previewShape: { shape, radius, center, axis }` and hover previews at
     radius 8 render as a clear sphere while radius 5 stays the exact cell
     ghost. The brush still places the exact voxel `brushCells` shape.

225. **Full-cube model overlays use the chunked path, same-model cutout faces
     cull, and voxel back faces are culled clockwise.** The operator's
     "Minecraft test build" world (57×62×50, 39,244 cells, every cell
     `minecraft:grass_block`) exposed three compounding faults:
     - **Every grass cell emitted all ten model quads.** Invictus
       `grass_block` compiles as six base full-cube faces plus four tinted
       `grass_block_side_overlay` faces (`fullCube:false`,
       `fullCubeGeometry:true`), so `voxelRequiresGroups` routed the entire
       39k-cell volume through the grouped mesher. The grouped general-model
       branch culled a touching face only when its neighbour was *opaque*;
       grass's overlay texture makes it `cutout`, so adjacent grass cells never
       culled each other and the volume produced 392,440 faces / 2,354,640
       vertices (10 faces per cell). The general-model culling rule now matches
       the cube branch: cull against opaque full-cube neighbours **and** against
       a same-value non-opaque full-cube neighbour; the same volume drops to
       21,982 grouped faces.
     - **Full-cube model geometry now stays on the greedy chunk path when the
       volume is chunk-eligible.** `voxelRequiresGroups(volume, table,
       { chunkOverlays: true })` permits opaque/cutout `fullCubeGeometry`
       models whose every quad is a full-face cube-boundary square
       (`modelOverlayPlan` validates and caches the face list); plain cutout
       cube blocks (glass/leaves) and translucent blocks keep the grouped
       path, and small/non-chunk-eligible volumes keep groups so CPU and UI
       paths never lose overlays. `tileForRender` / `tintForRender` now fall
       back to the first matching `entry.quads` face because full-cube model
       entries have `tiles` = -1. `voxelChunkMeshPacked` emits extra overlay
       quads into a separate list appended after all base quads, greedily
       merged per plane by tile/tint (outline masks `[0,0]`, since the base
       greedy masks already draw geometry edges), using flat 12-float corners
       (nested corner arrays produced NaN vertices and vanished overlays; the
       check asserts every packed float is finite). Palette cutout entries set
       the chunk record `voxelAlphaMode: 1` so the shader discards transparent
       overlay texels. The operator world becomes 15,070 faces / 90,420
       vertices; the retained initial build falls from ~2.4-3.0 s to ~0.4-0.5 s
       (Node chunk build 203 ms), a brush stroke only rebuilds dirty chunks,
       and a 24×6×24 grass slab matches the grouped CPU render at MAE 0.89 /
       0.075 % >48 (green and brown pixels both >3k). Orbit frames on the
       operator world at 1108×900 SwiftShader fall from ~2,400 ms to roughly
       66-83 ms; at 408×450 the p50 is 16.7 ms.
     - **Voxel back-face culling needed clockwise front faces.** The WebGL2
       mesh path ignored `object.cull`. Opaque voxel chunks/single meshes set
       `cull: true`; enabling `gl.CULL_FACE` with `gl.frontFace(gl.CW)` (the
       voxel corner contract is outward in y-down user space, so the retained
       camera maps front faces clockwise) cut the full-viewport SwiftShader
       orbit frame from ~100 ms to ~66 ms. A depth prepass was tested and
       rejected: the voxel fragment shader's cutout `discard` prevents early-z
       on SwiftShader, so the extra depth draw measured slower (83 ms vs
       66 ms). The outline shader also skips all fwidth/barycentric distance
       math when the fragment's mask is 0 (overlay quads and unoutlined
       interior fragments). Stroke pointer moves are coalesced to one edit per
       animation frame (`stroke.pendingPointer` / `moveFrame`; pointerup
       flushes the final pointer) so high-polling-rate mouse events cannot
       queue multiple edits and renders into one long task.
     - `tools/voxel-blocks-check.mjs` now has 79 assertions including grouped
       grass culling (2×2×2 = 40 faces), grass overlay chunk routing and finite
       packing, and the medium-volume browser grass parity above.

226. **Minecraft-style voxel rules are pure, toggleable, default-on and saved
     per object.** `engine/src/voxel-minecraft.js` owns the deterministic rule
     pass and `engine/src/scene-schema.js` persists `minecraftRules` on every
     voxel object (and `.s`-style optional `f` fluid level on sparse cells):
     - **Rule set and storage.** `flowingWater`, `flowingLava`, `grassToDirt`,
       `infiniteWater`, `blockConnections` and `animations` all default to true;
       `normalizeVoxelMinecraftRules` preserves explicit `false` toggles and
       `minecraftRulesKey` enters the editor history key, so rule toggles are
       one undo step each. `objectFromDocument` / `objectToDocument` keep the
       field in scene.json. Voxel Studio's topbar `Rules…` button opens
       `#voxel-rules-popover` with one checkbox per rule;
       `voxelStudioState().rules`, `voxelRulesState()` and
       `setVoxelRules(patch, objectId)` expose the same model. Enabling a flow /
       infinite-water / grass rule immediately propagates it through the rule
       pass; toggling it off leaves existing cells untouched. Pure and browser
       checks: `tools/voxel-minecraft-check.mjs` (38 assertions) plus the
       existing 315 editor and 79 block checks.
     - **Water and lava flow.** `applyVoxelMinecraftRules` recomputes derived
       flowing cells from source cells (cells with no `f`) to a fixed point
       inside the current volume bounds. Water spreads up to level 7, lava up
       to level 3; falling fluid resets to level 1, horizontal spread only
       continues from a cell with solid support below (or a source), and
       flowing cells carry `f` (1..7) while source cells carry no `f`. Removing
       or covering a source drains/relocates its stream; placing a solid into
       the path reroutes it; `flowingWater:false` / `flowingLava:false` keeps
       the corresponding fluid static. Fluid cells render through one unified
       grouped-mesher pass (`voxelRequiresGroups` true) covering sources and
       flowing cells: surface height is `8/9` for a source, `(8-f)/9` for
       flow level `f` (minimum 1/9), and full height `1` for stacked cells
       (falling columns and stacked sources). Each top/side vertex averages
       the same-fluid heights of the 2x2 cells around that corner in fixed
       order, so unequal levels meet in a continuous slope with matching
       shared vertices; interior faces between same-fluid cells are never
       emitted (two adjacent sources emit 10 faces instead of 12, a
       source+f2 pair emits 8 with y values 8/9, 6/9 and averaged 7/9 at the
       shared edge), eliminating the per-block vertical panes. Side faces
       against opaque full cubes and same-fluid cells are culled; top faces
       under same-fluid cells are culled. Water's grayscale `water_still` /
       `water_flow` strips multiply by the fixed `#3f76e4` tint (verified in
       the browser viewport and picker); lava keeps its orange strips and uses
       the animated `lava_flow` strip even for source cells when Invictus's
       still strip is a single frame. Fluid levels survive schema
       normalisation, clone/copy/paste, digest/history and project
       round-trips.
     - **Infinite water.** With `infiniteWater` on, a water cell with at least
       two horizontally adjacent source neighbours and support below (solid
       block, source water, or the volume floor y=0) becomes a source; the flow
       pass reruns to a fixed point (two source ends of a 3x1 floor make the
       middle cell a source; with the rule off the middle stays level 1).
     - **Grass cover.** A grass block with an opaque full block directly above
       turns into `minecraft:dirt` (palette entry appended when missing);
       uncovered grass, water and transparent glass covers stay grass; cutout
       full-cube model blocks such as grass/podzol count as solid opaque covers
       while glass/leaves do not. The rule is disabled by `grassToDirt:false`.
     - **Fence, wall and gate connections.** `connectionKindFor` classifies
       fence/wall/fence-gate blockstates, `compileBlockModel(..., {properties})`
       overrides blockstate properties, and `createConnectionModelResolver`
       lazily compiles/caches neighbour variants with texture-array tiles.
       `voxelMeshGroups` derives per-cell properties from the live occupancy map:
       fences connect to solid blocks, fences, walls and gates; walls connect
       with tall arms to solid/wall neighbours and low arms to fence/gate
       neighbours; fence gates sit on the X axis by default and rotate to the
       Z axis when only north/south neighbours connect, setting `in_wall` when
       a side neighbour is a wall. `voxelBlockTableForObject` attaches the
       resolver and nulls it when `blockConnections` is off, so the toggle
       falls back to each block's single post model (studio fixture mesh 573
       faces connected vs 525 disconnected / off -> on restored 573 after the
       unified sloped fluid surface removed interior panes; fluid faces are
       included). Fence and wall models keep their textures
       through `attachVoxelModelTiles`.
     - **Rule edits run through the real pipeline.** `applyVoxelVolumeResult`
       runs `simulateVoxelObjectRules` after every accepted studio edit and
       records the rule pass as edit info on the same history snapshot; a
       pointer test placing water and stacking stone on grass verifies flow
       cells and grass-to-dirt appear in scene.json, and undo/redo restores the
       rule toggle.

227. **Block animation playback, Voxel Studio transport controls and
     Editor/Rendered parity.** `state.voxelAnimationPaused` plus
     `state.voxelAnimationTimeMs` is the block animation clock;
     `voxelAnimationShouldRun()` is false when paused, when no animated
     texture layers exist, or when no voxel object has `animations: true`.
     `voxelAnimationState()` reports `playing`, `paused`, `enabled`, `stopped`
     and a frozen `timeMs` when not playing. The Voxel Studio topbar now has
     `#voxel-anim-play` / `#voxel-anim-pause` / `#voxel-anim-stop` (icon
     buttons matching the main play cluster): Pause freezes the clock and
     frames, Play resumes, Stop resets the clock to 0 and pauses. The main
     scene toolbar's Play/Pause/Stop simulation buttons also synchronise the
     block animation clock so pressing Play resumes block animations and
     Pause/Stop freeze or reset them. The animations rule toggle disables the
     transport buttons, freezes `timeMs` and frames, and resuming re-enables
     playback. The topbar also has an `Editor` / `Rendered` segmented control
     wired to the same `setRenderMode` as the scene toolbar, so the frame
     output uses the same style as outside Voxel Studio; Rendered mode hides
     block outlines (`voxelOutlineVisibleNow` returns false in Rendered, Play
     or export) and `drawOverlay` returns without drawing volume bounds, hover
     boxes, mirror planes, selection boxes or ghost previews. Editor mode
     restores those overlays and outlines, and the chosen mode persists after
     leaving the studio. `voxel-minecraft-check` captures campfire, nether
     portal and water/lava frames at fixed times through a same-render-frame
     stacked-canvas composite (3879 changed pixels at t=0 -> 800 ms), checks
     frame-size layer packing (128 px for the flowing-fluid/portal strips),
     verifies Pause/Play/Stop frame locks and
     the animations-off control disable, checks Rendered has
     `outline.visible === false` while Editor has `true`, and checks the main
     toolbar's aria-pressed state stays in sync.

228. **Voxel picker icons follow the rendered material, not a raw particle
     texture.** `rebuildVoxelBlockLibrary` now kicks off
     `decorateVoxelBlockLibraryThumbnails`: water / flowing_water /
     bubble_column entries load their thumbnail strip, crop the first square
     frame, multiply by the fixed `#3f76e4` water tint and raise icon alpha
     2.4x so the blue reads on the dark picker tile (world opacity is
     unchanged); campfire and soul_campfire compose a 64 px data-URL icon from
     the lit log and fire strips (crossed logs + flame frame) instead of the
     model's `particle`/oak-log texture. `blockSummaryFromLayers` passes the
     block ID into `selectStateModels`, so the summary for a campfire selects
     the lit `campfire` model instead of `campfire_off`. Generated data URLs
     update both the library entries and every matching `.voxel-block-swatch`
     / `.voxel-swatch` image, and `voxelBlockEntryForValue` now keeps the
     library entry even when a block definition exists so the palette swatch
     gets the decorated icon too. `voxel-minecraft-check` samples the live
     library water icon (avg `[50, 92, 179, 185]`, blue > red by 129) and
     campfire icon (795 orange/flame pixels plus 126 log pixels), and checks
     the rendered viewport water pixel is blue (`[97, 108, 129]` at the
     fixture's source surface). The remaining picker icons keep the Invictus
     catalogue textures (fences, walls, gates already ship icon-like side
     textures).
229. **Block light is a deterministic voxel field, not a list of point lights
     guessed from shapes.** `engine/src/voxel-light.js` carries vanilla 1.21.1
     luminance levels (torch 14, glowstone/lava/campfire/sea_lantern 15,
     soul_lantern/soul_torch/soul_campfire 10, nether_portal 11, redstone_torch
     7, ...; model states such as `lit=true` / `charge=1` resolve, redstone_lamp
     defaults unlit, lava_cauldron/flowing_lava stay 15) and runs descending
     bucket BFS over voxel cells, so opaque cells block/attenuate and coloured
     emitters tint adjacent surfaces. Each vertex packs flags into 32 bits:
     render flags 0-2, block level 3-6, self emission 7-10, colour index 11-14,
     material code 15-18, sky level 19-22; meshers sample the six face vertices
     for smooth per-vertex block light and self-emission. Retained WebGL2 decodes
     those flags in the lit vertex shader and adds block light + emission;
     non-voxel objects receive voxel emitters through the ordinary lighting
     emitter list, capped by `baseLightCount` so voxel meshes do not double-count
     their own field. `tools/voxel-light-check.mjs` (13 assertions) pins the
     emission table, stateful blocks, colours/materials, BFS falloff and
     occlusion, sky fill, packed flags, mesher sampling and deterministic output;
     `tools/shader-pack-check.mjs` verifies the live voxel frame changes when
     world lighting is toggled (MAE 5.53 on the probe) and restores.
     `tools/voxel-minecraft-check.mjs` (38 assertions), `tools/voxel-blocks-check.mjs`
     (79) and `tools/voxel-edit-check.mjs` (315) still pass.

230. **OptiFine/Iris shader packs are translated, not executed as native GL.**
     `engine/src/shader-pack.js` reads the `shaders/` ZIP root, `shaders.properties`,
     `program(s)/*.glsl`, `world0|world-1|world1/*.vsh|.fsh`, custom `tex/`
     images, `DRAWBUFFERS`, legacy GLSL 1.20 fixed-function symbols, `gl_FragData`,
     `gl_TextureMatrix`, `mc_Entity`, block/sky lightmap and `gtexture`, and
     rewrites them to GLSL ES 3.00 for WebGL2. `runtime/shader-pack-gl.js` runs
     the deferred chain: shadow map, sky background, pack geometry into
     `colortexN`, then enabled deferred/composite/final passes with ping-pong
     buffers. Four traps were measured while bringing Solas and BSL up without
     committing either pack: (a) `shaders.properties` has its own
     `#ifdef/#ifndef/#else/#endif` conditionals; ignoring them made Solas'
     `#ifndef SSAO` block disable `deferred`/AO permanently and leave colortex5
     black, so property toggles are stored as `{key,value,condition}` entries and
     evaluated with the pack's final defines; (b) pack math is Minecraft-block
     sized and OpenGL `-Z` view space, so the renderer scales model + camera eye
     by `worldScale` (default logo 0.095, voxel probe 1), uses a standard
     perspective/orthographic projection with near/far 0.05/512 in that scaled
     space, flips the camera Z basis for `gbufferModelView`, and runs the shadow
     pass from camera-relative world coordinates; (c) any texture creation or
     one-time upload must bind through a scratch unit - creating a new
     `colortex1` while binding Solas `composite1` on unit 1 clobbered
     `colortex0` and turned the frame grey/black, the same unit-clobber class as
     the earlier noise/shadow upload bug; (d) packs like Solas' `final` write only
     `.rgb`, so the editor's alpha-enabled canvas needs its viewport cleared to
     alpha 1 and alpha masked during the final quad, otherwise the entire frame
     is transparent over the underlay. The local compatibility check compiled and
     linked every used program from current BSL v10.1.10 and Solas 3.10 archives
     (54 programs across the BSL/Solas smoke test; 11 draw calls each in the
     scene editor), and both produce visible lit logo and voxel frames; those
     archives stay under ignored `out/shader-packs/` and are never committed.
     `tools/shader-pack-check.mjs` (61 assertions) generates a synthetic
     OptiFine-style pack, uploads it through the real `#world-shader-pack-file`
     input, verifies the conditional pass chain, saves the `application/zip`
     asset into `scene.json` + `assets/` and reloads it, and confirms the
     uploaded pack survives project round-trip. It also covers the
     custom-uniform evaluator, day/night scrubber/cycle/freeze controls, pack
     time uniforms and sky change, and day/night persistence.

231. **Ray tracing is opt-in deterministic voxel DDA in WebGL2, off by default.**
     `world.raytracing` defaults `{ enabled:false, reflections:true, shadows:true }`
     and is exposed in the World popover; when enabled in Rendered mode it routes
     to retained WebGL2 and reports `worldState().raytracing.info`. Each voxel
     volume packs into one RGBA8 3D texture (`engine/src/voxel-raytrace.js`:
     rgb block colour, alpha 0 empty or 16..255 occupancy + emission), and the
     lit mesh fragment shader (`runtime/backend-webgl2.js`) casts DDA rays in
     object-local cell space: a shadow ray toward the primary directional light
     (0.28 multiplier on occlusion) and one reflected ray sampled for emitted
     voxel colour. The inverse model matrix maps world ray directions into each
     volume's local grid; textures are cached by object id + volume key and freed
     when the object/volume disappears. Reports include `mode`, `shadows`,
     `reflections`, `volumes`, `draws`, `voxels`, `emissiveVoxels`; shader-pack
     frames report `mode:'shader-pack'` ownership instead of silently pretending
     the voxel DDA ran. The 3D texture stays on unit 2 and lit programs bind a
     1x1x1 dummy when ray tracing is off so WebGL validation never sees an
     unbound sampler3D. `tools/raytrace-check.mjs` pins the packed layout, DDA
     hit/miss/occlusion/diagonal ray/local mapping and determinism (9 checks);
     `tools/shader-pack-check.mjs` verifies toggling ray tracing changes the
     voxel frame (MAE ~1.0), shadow-only (~0.65), reflection-only (~0.69), the
     two modes differ, disabling clears info, and lighting off/on changes and
     restores the frame.

232. **Pack projection must use this engine's horizontal FOV, not textbook
     vertical FOV.** `engine/src/camera.js` defines `fov` horizontally
     (`focal = width / 2 / tan(fov/2)`), so NDC is
     `x/(tan*z), aspect*y/(tan*z)`. The pack renderer used `sx=1/(tan*aspect)`,
     `sy=1/tan`, which shrunk every pack frame by `1/aspect` about the centre;
     at 1280x800 the BSL/Solas image was 81 % of the CPU-picked artwork size,
     so clicks in Voxel Studio landed on a different face than the block under
     the pointer. `projectionFor` now uses `sx=1/tan, sy=aspect/tan`. The
     scaled flat-colour probe (`worldScale=0.426`) measures a pixel-identical
     green mask between the normal renderer and the minimal pack: both
     `minX=687, minY=371, maxX=823, maxY=446, count=4640, centroid=(760.24,407.27)`.
     `shader-pack-check` also places one block at the same click pixel in
     Editor and in Rendered + pack + ray tracing and requires the same cell.

233. **Voxel textures in shader packs need per-fragment atlas wrapping and a
     flat layer index.** Voxel meshes store greedy-merged cell-coordinate UVs
     plus the texture-array layer in `a_voxel.x`; a pack samples a single
     `sampler2D` (`st_texture` or `gtexture`). Computing
     `fract(st_attr_uv)` in the vertex prelude collapsed every integer cell
     corner (0 and 1 both wrap to 0) and sampled one atlas texel, making every
     block flat-coloured — glowstone lost its yellow/dark veins and looked
     like a blank block. The translator now forwards raw UVs from the vertex
     shader, carries `flat out/in float st_packTile`, and rewrites
     `texture(st_texture|gtexture, uv)` in voxel fragment programs to a helper
     at the top of the shader that wraps `fract(uv)` per fragment and selects
     the atlas cell. The helper is emitted above any pack helper functions
     (Solas samples the atlas in a function before `main`). The minimal pack
     on a single glowstone cube now measures 38,273 bright yellow texture
     pixels and 43,666 dark vein pixels, and the pack + engine masks stay
     pixel-identical at `worldScale<1`.
     Separately, block-light bits live in the per-vertex flag word; the
     fragment `v_voxel` varying must be `flat in/out` in both lit and unlit
     mesh shaders. With smooth interpolation the low tint bit flipped across
     faces as the interpolated light values crossed integer boundaries, painting
     high-contrast stripe bands over every textured voxel surface in Rendered
     mode. The flag-driven tile/tint lookup now reads the provoking vertex.

234. **Premium rendering adapts preview resolution, and reports real timings.**
     `runtime/shader-pack-gl.js` runs 9+ fullscreen pack passes and the voxel
     raytracer runs per-fragment DDA, so interactive rendering scales their
     internal targets in quantized buckets (1, 0.75, 0.5, 0.35, 0.25, 0.2) and
     upscales in the final pass (pack) or through an offscreen RGBA8 FBO plus
     fullscreen blit (raytracing). `scene3d` adapts `premiumQuality` from the
     frame-to-frame rAF interval after paint (after a 2.5 s compile grace and
     only after two consecutive slow frames, so a stationary scene keeps full
     resolution); drag/raytrace previews honour both the drag quality and the
     adaptive bucket. A release/full render request resets premium quality to
     1, restoring the full-resolution frame. The pack renderer's `frameMs` was
     previously `timeSeconds * 1000` (seconds since renderer creation) and
     reported ~11.6 s for a 6 ms frame; it now measures the actual frame,
     reports `renderWidth/renderHeight/renderScale`, and deletes cached
     ping-pong FBOs once per frame instead of after every pass. The raytrace
     shader caps DDA at 24 steps during preview (96 at rest) and scales its
     viewport. The voxel probe's animated glowstone/lava ticks at 80 ms, so
     idle animation caps on-demand frames at ~12 FPS on software GL; adaptive
     preview scaling plus the 0.2 bucket lifted a BSL drag preview from 0.4
     FPS to ~4 FPS on this SwiftShader host, while hardware renders stay at
     full resolution because the first fast frames never enter adaptation.
     `--` pack archive and scratch files remain under ignored `out/`.

235. **Grouped voxel flags are 32-bit, and model faces sample the air in
     front.** `voxelMeshGroups` writes packed vertex flags through
     `finishGroup`, which used `new Uint8Array(group.flags)`. That truncated
     block-light, emission, material and sky bits above bit 7, so every
     grouped voxel mesh (grass/snow full-cube models with overlays, cutout and
     translucent groups) sent sky 0 to a shader pack and rendered black under
     BSL/Solas even while a plain stone cube on the fast path was lit. Groups
     now store a Uint32Array, and `packVoxelGroupAttributes` keeps the full
     value. Model-path faces also sampled the opaque cell itself via
     `lightCellVertex`; faces lying on the cell boundary now sample the four
     air cells in front with `sampleVoxelFaceVertexLight`, partial model quads
     keep cell light. Sampling a field coordinate outside the sparse volume is
     treated as open sky air when above the field floor (sky 15) and dark
     below it, because side faces on the volume edge otherwise averaged
     out-of-range cells as sky 0 and stayed black even after the flag fix.
     `grass_block` is also general material 0, not BSL foliage: mat 1 boosts
     diffuse 1.8x and forces plant normals, which made sunlit grass neon mint.
     `short_grass`, flowers and saplings keep material 1. `voxel-light-check`
     (13 assertions) pins a Uint32 grouped mesh with sky 15 on model top faces,
     material bits surviving grouping, and the open-air out-of-bounds sample.

236. **Day/night is a persisted world setting evaluated by pack properties.**
     `world.dayNight` holds `{ time, autoCycle, frozen, cycleSeconds }` with
     `time` in Minecraft ticks (0 = 06:00 sunrise, 6000 = noon, 12000 = 18:00
     sunset, 18000 = midnight), default noon, cycle off, 120 s per day. The
     World popover's Day / Night section has a time scrubber with an HH:MM
     clock, cycle length, Automatic time cycle and Freeze time. Scrubbing
     keeps undoing stable (no history entry per input tick), toggles record one
     entry, `frozen` pauses an enabled cycle without clearing `autoCycle`, and
     the rAF cycle loop advances time only in Rendered mode. Time is saved in
     scene.json and restored by project/bundle load and undo.
     Shader packs receive `worldTime` and `sunAngle = time / 24000`; the new
     `evaluatePackCustomUniforms` evaluates `variable.*` / `uniform.*`
     expressions from shaders.properties in order (`frac`, `if`, `clamp`,
     `max`, `sin`, ...) so BSL and Solas derive their own `timeAngle`,
     `timeBrightness` and `shadowFade` instead of a hardcoded noon. The BSL
     formula gives timeAngle 0.25/brightness 1 at noon, 0.53185/0 at sunset,
     0.75/0 at midnight and 0.96815/0 at sunrise. The shadow map uses the same
     smoothed `timeAngle`, `sunPathRotation = -40` (both packs' overworld
     default) and flips to the moon at night so the sun direction moves with
     the clock; the fallback sky shader renders a daylight/night gradient,
     twilight horizon, sun disc during day and moon disc at night. The
     backend must forward `shaderPack.time` to `shaderPackRenderer.render`
     (the first wiring passed the request object without the top-level time
     and every frame stayed at noon). Time state is reported in
     `worldState().dayNight` / `measure().world` and via
     `setDayNight()/dayNightState()`. Scrub to 18:00 on a grass platform to see
     warm twilight, to 00:00 for a dark moonlit scene, and to 09:00/15:00 for
     direct sunlight on side faces; a sunlit top at noon is daylight, not
     emission. `tools/shader-pack-check.mjs` (61 assertions) covers the
     evaluator's four key times, scrubber labels, pack uniform/sky change,
     automatic advancement, Freeze stopping it, and project round-trip;
     `tools/voxel-light-check.mjs` pins the grouped-flag regression.

237. **Retained voxel previews never drop resolution.** The premium preview
     scale (`premiumQuality`, passed as `renderScale` to the retained backend)
     exists for fullscreen shader-pack/raytracing passes, not for geometry; a
     voxel scene with shader packs enabled was being rendered at `renderScale`
     0.2 during a camera drag, so the whole scene went blurry even though a
     retained frame is a handful of draws. `renderWebGL2Retained` now detects
     a visible voxel object and keeps `renderScale = 1` for the entire drag and
     release, while raytracing lowers its DDA step counts through
     `raytracing.preview` instead. `measure().render.renderScale` reports the
     scale (`tools/voxel-render-check.mjs` asserts drag, held-drag and release
     frames all stay retained at 988x800 and scale 1).

238. **Transparent voxel blocks need a depth sampler copy under shader packs.**
     `gbuffers_water` in BSL/Solas samples `depthtex1` while the same geometry
     pass is attached to the real depth texture. WebGL2 rejects sampling a
     texture bound to the active framebuffer, silently dropping the entire
     translucent draw, which made glass/ice/water invisible in Rendered mode
     under both packs. The pack renderer now owns a sample-only
     `depthCopyTexture` (blitted from the real depth attachment before opaque
     and again before translucent passes) and binds `depthtex0/1` to it.
     Transparent blocks also carry pack material ids (water 7 -> 20000,
     ice 8, glass 9, portal 10 -> 20300); ice/glass intentionally stay on the
     general material path because BSL's 201/202 reflection path produced
     whiteout halos without reflection aux buffers, while `gbuffers_water`
     still draws them as translucent. The synthetic `gbuffers_water` probe in
     `voxel-render-check` samples `depthtex1` and finds 8893 magenta pixels;
     the real BSL and Solas packs were checked live with ice/glass visible in
     both.

239. **Model quads are emitted front-face-wound, and only closed models are
     back-face culled.** Compiled block models arrive with mixed winding
     (cauldron: 95 positive / 75 negative; stairs: 11 / 4), and the grouped
     mesher used a fixed triangle order that could emit back-facing triangles
     for either winding, making faces vanish at some viewing angles. Each
     model quad now measures its cross product against the declared normal and
     reverses its emitted triangle order when needed (cauldron: all 340
     triangles front-facing). Closed multi-element models also expand into
     coplanar opposing quads (cauldron: 170 quads from 78 source faces), which
     z-fight when drawn double-sided; `compileBlockModel` detects coplanar
     opposing pairs and marks `cullBackfaces`, except for intentionally
     double-sided foliage/plants/leaves/rails/panes. Pane/bars variants now
     resolve as `pane` connections so adjacent panes form a wall instead of
     isolated posts. `tools/voxel-render-check.mjs` (33 assertions) pins the
     pane resolver, cull flags, cauldron winding, lens framing and controls.

240. **Orthographic and fisheye lenses preserve framing for voxel scenes.**
     Switching Perspective -> Orthographic used to leave `orthoHeight = 360`,
     turning a fitted 12-block voxel build into a speck; `setLens` now matches
     the previous lens's apparent height (2*tan(fov/2)*distance/aspect) for
     both the orbit camera and scene camera, and converts back on Ortho ->
     Perspective. Fisheye meshes render on the retained WebGL2 path through a
     radial vertex projection matching `engine/src/camera.js` exactly: half
     FOV baseline, `A_s = A + w*(PI-A)`, `k = 1/(1-w)`,
     `r = tan(min(theta, pole)/k)/tan(A_s/k)` (w=1 is theta/PI), radial depth
     from near 0.05 to `fisheyeFar`, and no backface culling under fisheye.
     Textured quad SVGs still fall back to the CPU fisheye compositor; packs
     are bypassed under fisheye because the pack projection is rectilinear.
     Orbit Home/Fit for fisheye solves distance from the actual projected AABB
     corners and keeps the eye outside the bounding sphere to avoid rim branch
     cuts. `voxel-render-check` asserts ortho perspective framing ratio,
     retained fisheye draws, Home fit bounds and camera-view orthographic.
     The retained fisheye draw itself is a six-face cube map, not per-vertex
     radial projection: per-vertex distortion stretched near-camera voxel
     faces and large greedy quads across the rim/branch cut, producing wedge
     fragments and texture/depth interpolation errors. Each 90-degree face is
     rendered with the normal perspective rasterizer and the composite
     fragment shader reconstructs the direction with the exact
     `engine/src/camera.js` inverse (`theta = k*atan(rho*scale)`, `dir` in view
     space). Cube-map face axes are left-handed relative to this engine's
     +Z-forward view space, so each face view is a reflection and the retained
     front-face rule is inverted per face (`cubeFaceReflects`). A magenta
     marker probe checks the rendered centroid against engine projection
     (2.47 px error on the 1280x800 harness).

241. **Voxel Studio has two controller-friendly camera control schemes.**
     The studio topbar's Orbit/Flight switch (`#voxel-camera-orbit` /
     `#voxel-camera-flight`, `aria-pressed`, persisted in localStorage) swaps
     the default orbit/pan/zoom controls for Minecraft-creative-style flight.
     Flight uses WASD movement, Space/E up, Shift/Q down, C boost and right-drag
     look; looking rotates the eye in place (target is recomputed from the
     fixed eye) instead of pivoting around the target. Both modes read a
     standard gamepad every frame (`startVoxelGamepadLoop`): orbit mode uses
     right stick orbit, left stick pan and LT/RT zoom; flight mode uses left
     stick movement, right stick look, A/RT up, B/LT down and bumpers boost.
     The same mapping is exposed as `applyVoxelGamepadInput(input, dt)` and
     `setVoxelCameraMode`/`voxelCameraMode`, with HUD hints swapping
     `RMB orbit` for `RMB look · WASD move · Space up · Shift down · C fast`.
     Gamepad polling calibrates each pad's neutral axes/triggers and stays
     disarmed until the sticks centre at least twice: a controller reporting
     non-zero resting axes (drift, unmapped triggers, or a stick held while the
     studio opens) must never make the default orbit camera fly away on entry.
     Once armed, deltas subtract the baseline and pass a 0.18 deadzone; orbit
     zoom uses a gentler 1.45^dt factor clamped 0.05..30. A disconnect prunes
     the calibration entry, and entering/exiting the studio resets it.
     `tools/voxel-render-check.mjs` (33 assertions) verifies the toggle, aria
     state, HUD, controller move/look/pan/zoom, keyboard flight, a fake
     off-centre pad staying disarmed on entry, calibration arming after
     centring, and right-drag orbit stopping on release.

242. **Raytraced voxel reflections are glossy, capped and cell-aware.** The
     operator's "fisheye ghost blocks" in Rendered mode were raytraced
     reflections, not a fisheye projection bug: the DDA volume stores one flat
     colour per voxel cell (including full cells for torches and panes), and
     the old shader added `hitLinear * (0.45 + emission*3.2) * (0.35 +
     fresnel*0.65)` to every surface at full mirror sharpness. On a grazing
     floor under a fisheye camera that painted bright full-cell rectangles
     around the shelter; a wide perspective render at the same camera showed
     the same boxes. The reflection term now scales by surface gloss
     `(1 - roughness)^2` (dielectric water/ice/glass/portal materials use
     0.9), uses a bounded `(0.14 + fresnel*0.55) * (0.55 + emission*0.9)`
     weight, and clamps reflected luminance against the local lit base
     (`0.38 + fresnel*0.36` for rough surfaces, `0.75 + fresnel*0.55` for
     dielectrics). On the operator house scene the reflection-on vs
     reflection-off canvas MAE dropped from 0.0107 to 0.0010 and max channel
     delta from 218 to 86, removing the ghost rectangles while keeping
     reflections visible; the shader-pack probe still measures reflection MAE
     0.065. `voxel-render-check`'s low-camera raytrace house asserts
     reflections change >500 pixels with MAE >0.0001, MAE <0.004 and max delta
     <40.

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
  reference and draws into `#gl-view`. Both keep the existing per-pixel
  compositor for frames they cannot represent: cubes, material graphs, fisheye,
  and intersecting non-parallel planes. Fallback reasons appear in the settings
  status line. CPU is the legacy Canvas2D/CPU compositor, kept as the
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

### Project documents and storage

`Project > Save` writes a `scene.json` plus an `assets/` directory. The scene
document contains the scene name, outliner groups, per-object visibility and
group membership, the camera, objects, transforms, opacity, render priority,
face-camera flags, primitive configuration and material graphs. Parsed SVG
docs, render trees, baked textures, material previews, render caches, selection
and the undo stack are derived and rebuilt on load.

Assets are referenced by manifest ID, never embedded by default:

```json
{
  "format": "setpiece.scene",
  "version": 1,
  "name": "Harbour Study",
  "assets": {
    "asset1": { "src": "assets/logo.svg", "type": "image/svg+xml" }
  },
  "groups": [
    { "id": "group1", "name": "Foreground", "visible": true, "collapsed": false, "parentId": null, "order": 0 }
  ],
  "camera": { "matrix": [16], "lens": "perspective", "fov": 48, "resolution": [1280, 960], "cropAspect": true, "aimFit": false },
  "objects": [
    { "id": "object1", "kind": "svg", "asset": "asset1", "matrix": [16], "visible": true, "group": "group1", "order": 0 }
  ]
}
```

`src` is relative to the project root or map URL, or an absolute `https://`
URL for a CDN-held asset. Relative references are resolved by
`app/project.js`; the editor uses a directory handle, while the web runtime uses
`loadSceneFromUrl(url, { assetBase })`, which resolves `assets/...` against the
scene URL or a supplied asset base. No absolute host paths and no data URLs are
written by default.

Local storage has two backends behind the same `FileSystemDirectoryHandle`
operations:

- **File System Access** (`showDirectoryPicker`) writes a real folder. The
  directory handle is stored in IndexedDB, so a later session can recall it;
  if the browser reports `prompt`, the Project menu exposes Reconnect and asks
  for permission on that click.
- **OPFS** (`navigator.storage.getDirectory`) is the fallback when the picker is
  unavailable. Assets are still files, just inside the origin's storage.
- **IndexedDB** is the last resort when both are blocked, for example on a
  plain-HTTP origin or in a restricted frame. It is reached as a runtime fallback
  while Folder mode is active; the sidebar labels the project `browser` and says
  the data is in browser storage.

The Project menu begins with a two-position **Static / Folder** switch. Static
shows New project, Export bundle and Import bundle; Folder shows New project,
Open project, Save, Save As, Reconnect and (when embedded) Open in a new tab.
The switch defaults to Folder when `showDirectoryPicker` exists and to Static
otherwise, respects a stored choice, and drives `Ctrl/Cmd+S` and `Ctrl/Cmd+O`.
Autosave and project restore run only in Folder mode.

Firefox and Safari do not implement the File System Access API, so their Folder
half is locked at Static. The lock icon sits over Folder and expands an inline
tooltip on hover or focus: folder saving needs the File System Access API, use
Chrome or Edge. Static mode writes files only through a bundle export/import and
does not leave a permanent explanatory line in the sidebar; the locked option's
tooltip is the explanation. FSA and OPFS require a secure context
(HTTPS or localhost), and a real folder also requires a top-level document; an
embedded editor shows `Open in a new tab` and a sidebar hint instead of
pretending the picker worked. The sidebar reports `(folder)` or `(browser)`
after a save/open; a browser project on a folder-capable origin is prompted to
use Save As to move it.
`HEADLESS_RENDER` is only about animation cadence: it must never disable
autosave or project restore, because the operator's browser/preview can report
`navigator.webdriver` just like the screenshot harness does.
The `viewer.local` screenshot origin is not secure, so it uses browser storage;
`tools/project-check.mjs` covers that insecure origin explicitly. A portable
bundle is a ZIP built with `fflate` (`scene.json` + `assets/`), downloaded as
`.setpiece.zip`; import accepts that or a bare scene JSON. `fflate` is vendored
at `app/vendor/fflate.js` (MIT), so the editor still loads from a plain static
server with no import map and no build step.

Derived material graphs are regenerated by the editor when the scene is rendered:
`refreshLoadedMaterials` selects each graph-bearing object and mounts the graph
editor. A game runtime will need the same evaluator or pre-generated material
textures; the scene JSON itself is runtime-shaped.

Limits: asset bytes live in the manifest files by design, so an asset that is an
absolute URL is not copied into a bundle. SVGs with external `<image>`/font
references still need dependency scanning. A load is atomic: every object and
asset is built before the live scene is replaced, so a missing asset reports
`asset not found` and leaves the current project intact; there is no relink
dialog yet. Material-graph edits dispatch `setpiece-graph-changed`, which marks
the project dirty and schedules autosave; they are not part of the scene undo
stack. The transport has no revision/merge handling; autosave is
last-write-wins. `tools/project-check.mjs`
covers serialization, OPFS save/reopen, bundle export/import, the FSA path via a
directory handle, the OPFS fallback, HTTP loading, and the missing-asset guard.


The scene viewport grid defaults to the horizontal XZ floor at y=0 only,
Blender-style. The XY artwork backdrop and YZ side wall are off; all three
planes are independently switchable for a future View-menu toggle. The planes
stay fixed at x=0, y=0 and z=0 and the spacing is tied to the scene, so the
lattice never slides as the camera moves. Only the generated line range expands
with camera distance/FOV to reach the viewport edges; at far zoom the minor
lines are skipped by a 2/5/10 stride, but every drawn line stays on a world
multiple. The X/Y/Z axis guides are fixed at the world origin, with no lateral offsets,
so all three visibly cross there and panning moves the view relative to them.
Each axis is extended past the radial fade radius: `max(gridExtent, viewSpan *
1.5, eyeToOrigin * 2.2, fadeOuter * 1.15)`. Its opacity is evaluated per short
world segment with the same floor-centred fade field as the lattice, with no
separate endpoint taper. The line therefore reaches zero at the same place the
lattice does instead of stopping or snapping to transparent near the origin.
The finite span also avoids projecting an endpoint at a tiny near-plane depth,
where canvas received million-pixel coordinates and dropped the whole path.
A guide that points directly at the viewer collapses to a point; it is drawn as
a small axis-coloured marker. Axis guides sit above the grid but below the
artwork and selection, so they never paint over scene objects. A small origin
crosshair is drawn above the artwork so the intersection remains identifiable when
the artwork covers it. `measure()` reports `axisDebug` with each guide's finite
projected half-length and common origin, and `gridDebug` with the patch centre,
step, extent, fade centre/inner/outer radii and the orbit eye. Every lattice
line is faded radially from the nearest floor point under the orbit camera:
full alpha around the viewer, fading outward. The lattice itself stays on world
multiples and the patch is centred on the view target, so orbiting moves the
fade across stationary lines instead of dragging the lattice with the camera.
This is not a screen-space vignette. The generated
patch level coarsens as the view pulls back, keeping a bounded line count while
the far fade still happens inside the patch. The alpha is emitted as twelve
constant-alpha pieces rather than one Canvas linear gradient: a gradient whose
endpoint lands far outside the viewport silently painted nothing at pitch 55,
leaving only the axes. The near-field alpha matters too: the theme's grid alpha
is only 0.085 for minor lines, so the camera-distance ramp keeps a wide full-
opacity region before it starts fading. Floor lines also receive Blender's
grazing-angle attenuation
`1 - pow3(1 - abs(forward.y))`, with a small floor so a level camera does not
erase the lattice completely.
Fisheye has **one** field control: its strength slider. 0% is a rectilinear
perspective at a fixed 60 degree baseline, 100% is the full 360 sphere, and
intermediate values grow the rim angle. There is no FOV control for this lens;
Perspective and Orthographic keep theirs. Both the camera inspector and the
toolbar Lens popover show the strength slider; opening the popover hides the
inspector's duplicate FOV/strength rows so only one slider is visible at a time.
The popover targets the active view: Orbit view edits the orbit camera, Camera
view edits the scene camera. Opening it selects that camera's settings and hides
the inspector's duplicate FOV/strength rows, so only one slider is live at a
time. Switching lens type changes only the projection; the camera matrix and
orbit target/distance stay put. Home and Frame camera are the explicit reframe
commands.
All FOV controls share the 5..170 degree domain used by Fit; a 20..180 range
used to clamp the handle above a fitted camera's own FOV. Camera-view wheel is a
dolly, not a second FOV control.

### Mouse mode strip

A fixed vertical icon row sits just right of the sidebar: `#mouse-modes` is
positioned `left: 12px` inside `main`, so the gap from the sidebar is a constant
12 px and the strip moves with the viewport when the sidebar collapses. Every
button is 32 x 32 px, all share the same left edge, and use a fixed 6 px vertical
gap inside a 4 px padded panel. The top button is the normal Select mouse mode
and is active by default; the second is Extrude and the two below it are
placeholder modes. The placeholders only change the active/pressed state until
their behavior is implemented. The selection highlight is a separate absolutely
positioned box that glides between buttons over 180 ms instead of swapping
backgrounds instantly. The Extrude icon's 16 px viewBox centre is exactly
`(8, 8)`.

Extrude mode grabs a visible scene face. Dragging a cube face changes that one
box dimension while the opposite face stays fixed. Dragging a vector shape
converts it into a `kind: 'extrusion'` object on the first real movement: a
single fill, disjoint fills, or a fill that contains every other fill uses its
exact flattened path contour as the side profile; the source document is kept
on both end faces. Side faces use colour sampled just inside the silhouette
edge. The inspector's Side colors row switches between Exact (one flat sample
per quad) and Smooth (the adjacent samples interpolated across the quad); plane
objects use their plane colour. This is what lets the Inkscape-authored logo use its outer rounded-square
vector rather than a raster trace. Other overlapping or clipped/masked/filtered
artwork uses a filter-free, high-resolution alpha union so shadows do not
become the silhouette and internal overlaps do not create side walls. The side
band is one separate entry, not one full-canvas entry per edge, with per-quad
flat fills and strokes. It always paints before the end faces, so it cannot
vanish when the visible end changes or the solid goes edge-on. Side picking uses
the exact silhouette. Both main faces are separately pickable and draggable. Depth is signed: a flat plane can extrude either way, and the
active end can pass through the fixed end, swapping which end faces outward.
Dragging empty space with Extrude active falls back to normal orbit/pan
navigation. Front/back faces change depth; a silhouette side face scales the solid
along that side's outward normal. A click without movement only selects.
`Escape`/right-click cancels and `Enter` commits; the whole drag is one history
entry. `measure().objects[]` reports `extrusion` with contour, point, face,
side and end-document counts plus `sideColorMode`, and `window.__scene3d.extrudeObject(id, depth)`,
`extrudeProbe(x, y)`, `sceneSnapshot()` and `loadSceneSnapshot(snapshot)` expose
it for checks. `tools/pick-check.mjs` asserts the strip geometry, gaps, sidebar
distance, default, icon centering, placeholder selection and the sliding
highlight; `tools/extrude-check.mjs` covers the behavior.

The scene list is a small hierarchy. Every object row has an eye toggle for its
own visibility. A named group row is laid out as eye, label, then a 24 px
chevron, with the item count pinned to the right edge. Clicking anywhere on the
row except the eye or chevron selects the group, including the empty space
between the name and the count; that empty area uses `cursor: pointer`. The chevron rotates
through a 160 ms transition while the child block slides closed/open via a
`grid-template-rows` transition (180 ms, opacity included), so the items do not
pop out. Child object labels are indented past the group label. Double-click a
group or object label to open an inline rename input sized to the row hit area;
the header, count and chevron do not move, Enter commits, Escape cancels, and
the name is preserved in `scene.json`. Every group and object also carries an
`order` within its parent, so groups and objects can be interleaved rather than
all groups being forced above all objects.

Drag any object row (with the current multi-selection) or a group row. The
hovered row's upper half inserts before that row; its lower half inserts after
it. The lower half of a group header inserts as that group's first child, with
the bracket indented one level deeper. A curved bracket shows the exact
insertion point at the target depth. Dropping on the empty list root appends at
top level. Group-into-own-descendant drops are refused. Groups nest: a group
stores `parentId`, grouping a subset of an existing group creates a child
group, and ungrouping promotes selected objects one level up. Visibility is
inherited through the ancestor
chain. Grouping acts on the current `selectedIds`; Ctrl/Cmd+G groups and
Ctrl/Cmd+Shift+G ungroups. Clicking a group row selects every visible
descendant, so G/R/S and alignment work on the whole group without a separate
transform model. Hidden objects and hidden group children stay in the list but
are excluded from rendering, page/selection outlines, framing and picking.
Group and per-item visibility are scene data, survive save/load and are one undo
step per toggle; `window.__scene3d.groupSelected()`, `ungroupSelected()`,
`setVisible(id, flag)`, `setGroupVisible(id, flag)` and `groups()` expose the
model for tests.

The scene name is an editable field in the sidebar header, stored as `name` in
`scene.json`, restored by project/bundle load, and used for image and bundle
export filenames. Renaming does not rename an open folder, but it is the name a
game or static export sees.

The top bar is one floating row of grouped controls: Orbit/Camera view mode, a
camera-settings icon that opens the active camera's lens type, FOV and fisheye
strength, navigation/history icon buttons, render mode, then Project, Settings
and Export. The FOV slider no longer lives in the left sidebar and the
Ortho/Persp/Fish buttons no longer occupy the top row; both are inside the
popover, positioned left of the inspector column. App settings uses the slider
icon; camera settings uses a camera-body icon. The sidebar's Help and Statistics
blocks are collapsed `<details>` sections by default, and the render-time
readout lives in Statistics instead of a permanent floating badge. The badge is
now only a transient action message.

The scene editor has a collapsed bottom workbench with Graph and Timeline
tabs. The Graph tab lazily mounts a Rete 2 editor from `app/graph/editor.jsx`,
bundled to `app/graph-editor.bundle.js` with `npm run build:graph`; the bundle
is committed so the editor still runs without a build step. Every scene object
owns its own material graph. Selecting an object saves the previous graph to its
owner and loads the selected object graph; a new object starts with its own
inert graph (only a Material output node), not a copy of the previous graph.
Graphs are not exported yet. The Timeline tab is a functional graph-over-time
editor: it shows the clip's tracks in a left gutter and an interactive canvas
with a time ruler, per-channel curves, diamond keyframes and a playhead. Drag
keys horizontally to retime and vertically to edit the value, click the graph
to scrub, use Duration/Loop/Add key/Delete key, and use the state-machine pills
in the header (or the state rows below) to preview a state's clip. While the
timeline is open and previewing, G/R/S in the viewport and transform/opacity
edits in the inspector write the previewed keyframe at the playhead instead of
mutating the authored matrix; Clear preview returns to normal editing. The
selected object or camera also shows its **animation path** in the viewport:
an amber polyline with a direction arrow and a diamond node at every keyframe,
with the selected keyframe node highlighted white/amber. It appears in Editor
mode whenever the selected target has a clip (Timeline open or closed) and in
Rendered mode only while the Timeline is open; Rendered mode hides the world grid, scene axes, and object/selection outlines
while keeping the top-right navigation gizmo, so the path and nodes are the
only artwork overlay.
Camera paths trace the animated eye through all camera tracks. The graph
header has a Fullscreen button; it expands the workbench to the viewport,
becomes Exit fullscreen, hides the dock tabs and grows the material preview from
64 to 128 px while leaving the top toolbar accessible. Escape exits fullscreen without closing the graph. Double-click
zoom is disabled in the graph area; wheel zoom and right-button drag-to-pan
remain. A Rendered/Editor toolbar toggle uses `object.materialScene` for
primitive shapes and an alpha-bounds tint for vector/raster objects. Rendered
mode is material-driven; there is no synthetic light pass, so an untouched
vector asset's material appearance matches Editor mode and framing it never
changes that appearance. Rendered mode removes the authoring viewport overlays
(world grid/lattice, axis guides, origin marker, page and object outlines,
selection boxes, camera frustums and collision volumes) while keeping the
top-right navigation gizmo; with the
Timeline open it shows only the selected target's animation path and keyframe
nodes. Closing the Timeline in Rendered mode leaves the clean artwork view. Opening the graph or entering Rendered mode does not apply the
starter graph. Graph nodes are selected by clicking them; the
selection is outlined, Delete/Backspace removes selected nodes, and the graph
header provides + Node and Delete buttons for the same actions. Deleting a node
also removes every connection touching it before removing the node itself.

The node library has 24 entries in Input/Pattern/Math/Color/Vector/Water/Output
groups: texture coordinates, time, value, constant color, Perlin noise,
Voronoi, checker, linear gradient, math, map range, mix value, color ramp,
mix color, brightness/contrast, hue/saturation, invert, combine vector, split
vector, vector to color, Voronoi edges, surface wave, water surface, object property and material output. The CPU
evaluator follows connections from the material output, so previews reflect
the graph rather than a fixed starter chain. Perlin noise has labeled Scale,
Detail and Dimensions controls above its port rows; controls occupy full-width
rows while input/output port pairs share rows on their own sides. Nodes with
vector-capable ports carry tiny representation buttons in the title bar:
vector vs component sockets for the input and output sides independently.
Switching one side removes only that side connections. The buttons sit in the
title row flex flow, not absolutely over the node, so a taller node cannot put
them over its ports. Perlin defaults to a vector input and vector output; UV
defaults to vector output. Scale is spatial frequency
(higher values make smaller features); Detail is the octave count (higher values
add finer layers). Dimensions is clamped to 1-4 and dynamically adds or removes
X/Y/Z/W input and output sockets; reducing it removes connections to the
discarded sockets. Hovering a field label shows the same explanation. Each
output channel samples a decorrelated N-dimensional value-noise field. The
Perlin node also emits a combined Vector output, and Combine vector, Split
vector and Vector to color move that value through the graph. The UV node
exposes X/Y float outputs for wiring into scalar inputs. Color controls use a custom HSV
popover with a draggable saturation/value square, hue slider and editable hex
field; the hex value is always visible in the node. The popover is positioned
beside the node being edited and closes on an outside pointerdown or Escape.
Graph connection changes invalidate the preview. A graph is active only when its
Material output color input is connected, and it is applied only to its owning
object; disconnecting the output clears that object material and restores its
original rendering. The starter graph therefore has exactly one node and no
effect. Vector/raster objects keep their original silhouette and are tinted
through their alpha bounds; primitive shapes receive the material as a full
surface texture. The node connectors are drawn to the visible socket edges; the
node wrapper must stay `overflow: visible` so sockets are not clipped. The Add menu has Primitives > Plane and Primitives > Cube entries. A plane is a
fixed 100 x 100 SVG-backed scene object; a cube is one object with six 100 x 100
faces composed through the painter order. Neither is an editable mesh. The
The default scene is the vector-only DeepSand logo. The water cube/graph demo is
opt-in with `?water=1`: it adds the cube, selects it, mounts the graph editor and
applies the Cartoon Water Simulator template in Rendered mode. Water-dependent
checks use that query; the normal startup never mounts Rete or builds the water
template. The Graph header also opens a Templates menu; choosing a template replaces the
selected object graph and loads a fitted view in the existing graph panel; it
does not enter fullscreen. Cartoon Water Simulator is a 27-node primitive graph
(UV/Time, split/combine vector, flow math, two Voronoi-edge masks and a
water/foam/vein color mix) using the reference colors and defaults (water
#0093ff, light foam #ffffff, dark foam #00368c). The edge masks warp their UVs
with noise and carry the time component from the combined vector, which gives
the squiggly moving foam borders rather than smooth circular cells. Foam and
vein nodes have independent phase, warp, motion-speed and drift controls, so
their outlines move and warp independently. `Foam scale` controls cell
frequency. Graph texture resolution is derived from the object's projected
pixel size with a 768 px viewport floor and a 256 px compatibility floor; the
old `Foam resolution` property is hidden and acts only as that lower floor, not
a target. The inspector exposes `Wave
scale`, `Wave speed`, `Wave height`, `Foam speed`, `Foam scale` and `Water
opacity`. Wave UVs are multiplied by the object X/Y
scale, so enlarging a cube adds proportionately more waves instead of making
each wave larger. The height property is divided by the cube's Y scale (or a plane's Z scale)
before vertex displacement, so changing the cube height does not change
world-space wave height. The mesh height is faded to zero at the top
rim, keeping the displaced surface joined to the cube sides; foam opacity is
boosted and faded with water opacity so low-opacity objects do not leave opaque
foam behind. Wave and foam scale are exposed as `Wave scale` property nodes in
the inspector. A Surface wave node emits height from the combined UV/time
vector; the height input is compiled into a GLSL expression evaluated in the
WebGL2 mesh vertex shader (a 24x24 grid), so the cube top itself is replaced by
the displaced surface rather than a flat plane with a separate effect on top.
Other cube faces use the same solid water color. The mesh is one WebGL2 draw
call restricted to its screen bounds, rasterised into an internal surface
(512 px on its long side by default, 256–1024 adaptive) and scaled into the
projected rectangle. Mesh resolution scales with the render quality, so a
camera-drag preview never pays for a full-size surface unless the frame budget
allows it. The surface stays live during camera drags and material ticks; slow
full-quality redraws lower the mesh resolution rather than switching to a flat
top, and the resolution rises again when frames are cheap. Shader compile and
water startup get short graces so the first expensive frame does not pin quality
down. Water material updates run at ~6.7 Hz (4 Hz while the camera is
interacting), and camera drags start at full
quality and adapt only when the measured render + paint budget cannot hold.
Static frames reuse cached entry rasters and composite through Canvas2D.

The measured live path after those changes is 60 FPS / ~1 ms render while idle
on the software backend; a camera drag starts at full quality and backs off only
when the measured render + paint budget exceeds the target. The graph preview
updates at ~6.7 Hz while the surface shader animates
continuously. An FPS meter sits above the axis gizmo; Settings toggles
it and stores the preference. Pinned inspector cards stay interactive and do
not duplicate when their subject is selected again. Dark veins
are mixed first and white foam second, so foam sits above the dark lines. A
Math max node combines the exposed water opacity with the foam mask, so foam
stays opaque while the blue body is transparent. The Material output has a
color input and an optional alpha input; a Value or
Object property can drive alpha, and the preview, canvas and material raster
keep RGBA; the WebGL preview uses straight (not premultiplied) alpha so a
semi-transparent blue does not gain a false green boost. The template exposes `Water opacity` (default 0.6) through a
property node, which appears in the selected object's inspector and edits the
live graph. Cube faces use the full textured material only on the top face;
side faces use a solid blue version sampled from the texture, so the foam
pattern is not repeated on every side. Supported graphs are compiled to a
WebGL2 fragment shader by `app/graph/compile-glsl.js`; unsupported nodes fall
back to the CPU evaluator. Animation is capped at ~6.7 Hz (4 Hz during camera
interaction) so the still-CPU 3D
compositor is not saturated by the water texture updates. The standalone Water
surface node remains available with its own WebGL2 shader. The other presets
are Toon Gradient, Procedural Cloud Field, Checker Foam and Lava Flow.

The part editor (`app/3d.html`) remains separate: it is for moving parts inside
one document and keeps the shared-pivot multi-selection from the previous step.

A part placement moves *that* node's subtree and nothing else. Sibling elements
that merely look nested are not: the DeepSand stripes sit in the lock body's
window but are a sibling of the body in the document, so lifting the body alone
leaves the stripes on the backplate and the body's projected stroke covers part
of them. Place them together (`--parts-depth=rect2,rect3:rect4`) or nest them in
the source. This is the strongest argument for a real scene document: the
grouping an editor shows must be the grouping the renderer moves.

Depth ordering is per *plane*, not per pixel: each node reports the distance
from the camera to the plane its world matrix spans, layers and draws are
stable-sorted far-to-near inside their parent, and coplanar shapes keep document
order because they share that distance. The two-card check in `tools/3d.mjs`
tests both directions. This is still painter's algorithm: intersecting planes
and a layer containing parts at several depths remain approximations, and a
z-buffer is the next step for both.

What is not, and is reported as `layer-3d-unsupported` rather than drawn
wrongly: clip paths, masks and filters under a camera — their geometry is in the
clipped node's user space and has no projection path yet. Also absent:
per-pixel depth, lighting/materials, and shaders.

Oracle: there is no Inkscape equivalent above the plane, so `tools/3d.mjs
--self-test` checks the identity limit (orthographic head-on must equal the 2D
render: max 1 of 255 on the logo, exact on the probe), the gradient ramp on a
tilted plane (worst 1.5 levels, linear in object space), edge shape
(orthographic 0 px bow, full 360 fisheye 0.54 px), two-card depth ordering in
both directions, and screen picking (the nearest card wins). Run it after any
change to `project.js`, `camera.js`, `pick.js` or the paint sampling path.

## Alignment and multi-selection

The **Align** section is a collapsible Inkscape-style panel in the sidebar. It
operates on multiple selected objects:

- Click an object row or an object in the viewport to select it. In the scene
  list, Shift-click selects the range between the previous anchor row and the
  clicked row; Ctrl/Cmd-click toggles one row. The range includes the camera
  row and a group row contributes all of its visible children, so camera and
  grouped objects work like ordinary rows. `state.selected` is the
  **primary/last selected** item; `state.selectedIds` is the full ordered
  object selection. `cameraInSelection` is separate from the primary
  `state.selected`, so a range can contain the camera while a group/object is
  primary; the camera row stays highlighted and alignment units include it.
  The inspector edits the primary item and opens on a plain row click.
- **Relative to** is `Selection`, `Last selected`, or `Origin`. Selection uses
  the union of all selected world bounds; Last selected uses the primary
  object's bounds and leaves that object fixed; Origin uses `0` for the chosen
  edge/center.
- **Align** has X, Y and Z rows of five buttons, matching Inkscape: max-to-min
  edge flush, start, center, end, and min-to-max edge flush. The outer two
  buttons put the moving objects' min/max edge against the anchor's max/min
  edge; the anchor is the last-selected (primary) object, shown by the accent
  bar in the Scene list. In 3D the extra Z row
  gives back/center/front alignment. Geometry is the world AABB of each planar
  object, so rotated artwork aligns by its actual extent.
- **Distribute** has centers and spacing for X, Y and Z. Centers keeps the
  extreme centres fixed and spaces the interiors evenly; spacing keeps the
  extremes and equalises the gaps between AABBs.
- **Rearrange** maps to `renderPriority`: bring front/forward/send backward/to
  back change whole-object compositor order, not depth.
- **Remove overlaps** packs selected objects along X, Y and Z in order, with
  independent spacing values. The first object on each axis stays put.

**Move selection as group** is a pressed/unpressed button under Relative to.
When on, Align and the edge-flush buttons compute one delta from the union of
the moving items and translate every moving item by it, preserving their
internal spacing. With Relative to: Last selected the primary/anchor item is
excluded from the moving set, so the rest of the selection can be positioned
against it without collapsing the layout. With Relative to: Selection the
union is the selection itself, so the operation is a no-op; Origin is the
useful absolute variant.

**Preserve group positioning** is the second compact icon toggle in that row.
When on, every top-level outliner group in the selection contributes one union
box to Align/Distribute; all selected descendants move together by that group's
delta, so nested structure and internal spacing are preserved while the group
competes as a single item with ungrouped objects and the camera. If the
primary/anchor is a child of a group, the whole top-level group is the anchor
and stays fixed. `window.__scene3d.setAlignPreserveGroups` exposes the toggle.

The camera is a first-class alignment item whenever it is part of the
selectedIds selection (Shift/Ctrl-click Camera). It contributes a zero-size
box at its eye position, so align centres can place the camera on the group
centre, Last selected can use the camera as a fixed anchor, and Distribute can
order it between objects. Its position is updated through the same premultiplied
world translation as artwork, one undo step, and the panel count includes it.
Rearranging and overlap packing remain artwork-only because the camera has no
render priority or geometry.

Alignment is one undo step per command. Distributing and aligning use bounding
boxes captured before any object is moved; recomputing a union after each move
would make the group chase itself. Multi-object G/R/S uses the selection
bounds centre as the shared pivot, with every object composed from its own
start matrix.

## Sidebar

The scene-list sidebar has a fixed 30 × 28 px toggle at its top right. It
collapses the 292 px `<aside>` through a 240 ms width/flex-basis transition;
the content fades and slides left while the chevron rotates 180 degrees. The
button is outside the clipped aside, so once collapsed only the button remains
visible at the top-left, and the viewport takes the reclaimed width. A
`ResizeObserver` on the canvas is debounced 160 ms after the last size change,
then rebuilds the backing store at the final width. Resizing on every animation
frame cleared the canvas faster than the full render could repaint it and read as
a black flash behind the sliding panel; the old bitmap stretches during the
transition instead. `window.__scene3d.setSidebarCollapsed(value)` / `toggleSidebar()` and
`measure().sidebarCollapsed` expose the state for checks.

## Camera fit to selection

The camera inspector has a **Fit selection** block. To use it while keeping an
object selection, select the objects first and Shift/Ctrl-click **Camera**; the
camera becomes the inspector target while `selectedIds` stays populated. A
normal Camera click clears the object selection. Or pin the Camera inspector:
the pinned card keeps its own Distance/Margin/Crop inputs and its Fit and
Fit button and Crop/Aim toggles target the current object selection even after
the camera row is no longer selected. `updateCameraFitControls()` runs before the inspector's
pinned/dismissed early returns, so those buttons enable from the object selection
count, and the pinned hint/result updates too.

- **Distance:** blank keeps the camera where it is. A positive value is world
  distance from the selection centre. In Fit mode the eye moves along the
  existing forward axis so the centre sits at that distance; in Aim mode it
  moves along the existing eye-to-centre ray.
- **Margin:** percent of the view reserved on each side, 0–45. Zero means the
  selection touches the frame edge.
- **Crop / Match aspect:** on by default. Fit first projects the selected AABBs
  and changes one camera resolution axis so the resolution aspect matches the
  selection. The shorter axis is trimmed, never enlarged, then the normal field
  fit runs at that aspect, so both axes use the requested margin instead of one
  axis keeping a band of empty space. With it off the authored resolution
  aspect is preserved. The setting is `camera.cropAspect`, saved in the scene
  document. Fisheye lenses are framed by dolly and skip this crop, because their
  radial projection made a resolution/aspect feedback loop unstable.
- **Fit:** changes only what is necessary to put the selected AABBs in view.
  Camera rotation and, unless a distance is entered, camera position are
  unchanged. Perspective adjusts FOV, orthographic adjusts `orthoHeight`.
  A fisheye's strength is not a zoom, so `Aim & fit` with a blank distance also
  solves the eye distance along the current forward axis; Fit alone still never
  translates. The authored fisheye strength and baseline are preserved.
- **Aim toggle:** sits beside Crop on the Fit row. With Aim on, the Fit button
  first points the camera at the selection centre, then centers the projected
  selection bounds and performs the same fit. The row is one line: a wide Fit
  button followed by compact Crop and Aim toggles. `camera.aimFit` stores the
  toggle choice and is saved with the scene document. With distance
  blank it rotates in place (and, for a fisheye, moves forward or back to the
  closest fitting distance). Centring and fitting alternate: centring rotates
  the camera and changes which field fits, so the final operation is always a
  fit with a verification pass. The old order fitted first and centred last,
  which could crop exactly the corners the fit had measured.

Objects with any AABB corner behind the near plane, or requiring more than the
170 degree perspective maximum, are ignored. The Fit hint reports
`N of M fitted`. The operation uses the camera object's own resolution aspect,
not the viewport, and records one undo step. `window.__scene3d.fitCameraToSelection({
aim, distance, margin })` exposes the same operation.

### Attachments and third-person follow camera

`attachments` is an optional scene-document section. An attachment has one child
(object or camera) and one parent (object or camera), a parent-local
`position/rotation/scale`, and optional follow settings: `positionLag` and
`rotationLag` in seconds plus a parent-space `lookAt.localPoint`. One effective
attachment per child is allowed; cycles and missing targets are skipped.
`engine/src/attachments.js` resolves attachments parent-first with a pure
topological order.

- **Editor:** select an object or camera; the inspector's **Attached to** select
  attaches it (preserving its current world pose by converting into parent-local
  space) or detaches it (keeping world pose). Offset position/rotation/scale,
  position/rotation lag, and a local look-at point are editable; Detach removes
  the relation. The parent list omits the item itself and anything that would
  create a cycle. Moving a parent moves attached children in the viewport,
  selection boxes, camera frustum and framing. G/R/S and inspector transforms on
  an attached child edit its attachment local offset; cancel and undo restore
  the previous offset. `window.__scene3d` exposes `attachments()`,
  `attachmentState()`, `attachTarget(child,parent,options)`,
  `detachTarget(child,{keepWorld})` and `updateAttachment(child,patch)`.
- **Runtime / Play / Lili:** attachments are resolved after physics in the
  fixed step. Character heading is set in `collision.js` from movement input
  (`rotation.y = atan2(-inputX, -inputZ)` degrees; local -Z is the entity's
  front, matching face-camera). Follow smoothing applies
  `1 - exp(-dt / lag)` to the parent's translation and quaternion rotation
  separately and then composes the local offset/look-at; position can therefore
  track nearly instantly while orbit yaw trails, with the subject still framed.
  First state snaps to the authored pose (`dt = 0`). Camera animation still
  overrides an attached camera while it is running. Editor Play and the
  exported Lili project advance the same solver with the same heading and
  produce identical camera matrices; `setAttachments(list)` is available on
  `createGame` for runtime changes.
- **Slice demo:** `demos/slice/scene.json` carries `player-camera`:
  camera child attached to `actor`, local position `[0,70,210]`, look-at local
  point `[0,4,0]`, `positionLag: 0.03`, `follow.rotationMode: 'locked'`.
  `play.cameraTurn` maps the `rotateCamera` action (keyboard `E`, controller
  `rb`) to a 90° toggle with a 0.16 s visual swing; movement is camera-relative
  through left stick / WASD. Pip is a camera-facing billboard, so `/play` is a
  Paper Mario-style locked-direction third-person view: position follows
  near-instantly while the camera yaw stays fixed until the rotate action.
  The editor shows the attached camera frustum; Lili parity for the attached
  scene is SSIM 0.9991 / MAE 0.1281.

### Input, movement frames, locked cameras, timing functions and timeline events

- **Input:** the optional `input` section stores `movementFrame` (`world`,
  `camera`, `character`) and named actions. Defaults are move = left stick +
  WASD/arrows, jump = controller `a` + Space, rotateCamera = controller `rb` +
  key `E`. The editor's **Controls** panel edits the frame and action
  keyboard/controller bindings (undoable, saved in scene.json) and shows
  Lux-Pad connection state; **Save/Reset profile** stores hardware remap
  profiles in localStorage via Lux-Pad's `createProfileStore`. The vendored
  Lux-Pad 0.2.0 bundle (`app/vendor/lux-pad.js`, MIT + SDL notices) is used only
  by `app/input/lux-pad-input.js` and the exported Lili input plugin; the
  simulation consumes plain action snapshots. `window.__scene3d`
  exposes `inputConfig()`, `setInputConfig()`, `updateActionBinding()`,
  `setPlayActions()`, `controllerState()`, `saveControllerProfile()` and
  `resetControllerProfile()`.
- **Locked camera:** attachment follow has `rotationMode: 'parent'` (default
  follow rotation) or `'locked'`. Locked cameras track position with
  `positionLag` but hold a world yaw. This engine's camera X axis is screen
  right (`lookAt` uses `up × forward`), so screen right for a -Z camera is world
  -X; a visual right turn increases R_y yaw by `stepDegrees` (looking -Z turns
  to world -X). `play.cameraTurn` selects
  action, step, `toggle|cycleRight|cycleLeft` and transition seconds; editor
  camera inspector shows Orientation, Turn action, Step, Time and Turn mode
  when a locked attachment is selected. Logical forward switches immediately,
  the visual yaw eases deterministic smoothstep, and the camera orbits the
  player. Runtime snapshots include `cameraTurn`.
- **Timing functions:** timeline side panel has Easing presets plus custom
  cubic-bezier and steps controls, with a live curve preview. Segment glyphs
  appear directly on track lines in `drawTimelineGraph`, and duplicate-time
  keys draw an instant connector with vertically stacked diamonds. Camera shot
  enter/exit and state-machine transitions use the same easing specs.
- **Reveal cameras / camera shots:** any scene camera can own a reveal shot
  (Animation clip, Enter/Exit duration + easing, Return camera, Lock input,
  Preview/Stop). Trigger action select gains Play camera shot and Stop camera
  shot; events/API can launch the same shot. Preview uses the viewport camera
  view non-destructively and restores the saved Orbit/Camera mode when done.
  `window.__scene3d` exposes `cameraShots()`, `addCameraShot()`,
  `updateCameraShot()`, `deleteCameraShot()`, `previewCameraShot()`,
  `stopCameraShotPreview()`, `advanceCameraShotPreview()`,
  `cameraShotPreviewState()`, plus Play hooks `playCameraShot()`,
  `stopPlayCameraShot()`, `playCameraShotState()`.
- **Timeline events:** each animation/camera clip may carry `events`. The
  timeline Events lane draws point/interval blocks, stacks overlapping/touching
  events vertically and draws an instant connector when one event ends exactly
  where the next begins. Click selects; drag moves and snaps to adjacent
  event boundaries; side controls edit name, time, duration, action type and
  target/parameter. APIs: `timelineEvents()`, `addTimelineEvent()`,
  `updateTimelineEvent()`, `deleteTimelineEvent()`, `selectTimelineEvent()`,
  and `timelineGraphLayout()` includes `eventLane`, `eventBlocks` and
  `instantEventPairs`. Events fire deterministically in editor Play, runtime,
  Lili renderer + game API and snapshot logs.

## Multiple cameras and camera animation

The scene document (v2) stores cameras as records in `cameras`, with
`activeCameraId` naming the active camera. Each record carries
`id`, `name`, `matrix`, `lens`, `fov`, `warp`, `resolution`, `orthoHeight`,
`cropAspect` and `aimFit`. The legacy top-level `camera` field remains a
normalized mirror of the active record, so older tools and v1/v2 documents keep
working; migration upgrades a singular camera into `cameras: [{ id: 'camera',
name: 'Camera', ...camera }]`. Duplicate ids are disambiguated during
normalization and an invalid `activeCameraId` falls back to the first camera.
`activeCameraFromDocument(doc)` returns the active record for runtime readers.

Editor behaviour:

- The scene list renders one `CAM` row per camera with a gold swatch; the active
  camera shows `ACTIVE` and a ring on its swatch. Clicking a row edits and
  activates that camera (and records one undo entry when the active id
  changes) without changing the view mode; double-clicking the row enters its
  Camera view. `+ Camera` in the scene header appends a camera cloned from the
  active one (`camera2`, `Camera 2`, ...), activates it and records undo.
- Orbit view draws every camera's frustum (selected blue, others gold) and its
  name. Single-clicking a camera icon selects/activates it and leaves the view
  mode alone; double-clicking the icon enters that camera's view. In Camera
  view the camera being looked through is not drawn, other cameras remain
  visible and a dashed ghost of the selected camera's authored pose is drawn
  whenever a preview/keyframe pose differs. Scrub, play or selecting a camera
  keyframe never forces Camera view: Orbit view stays Orbit and shows the
  selected camera frustum moving through its keyed poses with the authored
  base pose dashed underneath (`measure().cameraDebug` reports each camera's
  display matrix, authored matrix, screen apex and ghost flag).
- The camera inspector shows the selected camera's name; Delete removes a
  camera only while more than one exists, reassigns any camera clips bound to
  it, and undoes as one step. Camera alignment/distribution and exports use the
  active record; `state.camera` is an alias/reference to the selected camera
  record so all existing FOV/fit/modal paths mutate the same data.
- API: `cameras()`, `addCamera()`, `removeCamera(id)`, `setActiveCamera(id)`,
  `renameCamera(id, name)`, `updateCamera(id, patch)`; `select('camera')` and
  `select(cameraId)` select/activate a camera. `measure().cameras` reports the
  active id and cloned records.

### Camera animation clips

`cameraAnimations` is an optional scene section of versioned clips:

```json
{
  "id": "cameraAnimation1",
  "name": "Dolly",
  "cameraId": "camera2",
  "duration": 2,
  "loop": false,
  "tracks": [
    { "property": "position", "keys": [{ "time": 0, "value": [220, 120, -260], "easing": "linear" }] },
    { "property": "target", "keys": [{ "time": 0, "value": [0, 20, 0] }] },
    { "property": "fov", "keys": [{ "time": 0, "value": 38 }, { "time": 2, "value": 56 }] }
  ]
}
```

Supported properties: `position` (world eye), `rotation` (Euler degrees),
`target` (world look-at point; when keyed it overrides rotation so flythroughs
and orbits can track a subject without solving Euler angles), `fov`, `warp`
and `orthoHeight`. Keys reuse the same easing values as object clips
(`linear`, `step`, `easeIn`, `easeOut`, `easeInOut`). `cameraAnimation.js`
exports `sampleCameraAnimation(clip, baseCamera, time)` which returns a new
camera record and never mutates the authored one; loop clips wrap, one-shot
clips clamp and report `finished`.

Editor authoring lives in the camera inspector's **Camera animation** block:
Clip select (New/Delete), Duration, Loop, Time scrubber, Capture key, Play and
Stop. When a camera is selected, the bottom **Timeline** workbench switches to
camera mode: the clip list shows clips bound to that camera, the property
selector offers `position`, `rotation`, `target`, `fov`, `warp` and
`orthoHeight`, the track list and graph draw camera tracks, and **Add key**
creates the camera clip if necessary then writes the selected channel at the
playhead. The same auto-create rule now applies to **every object kind**
(vector, shape/plane, cube, voxel): pressing Add key with no clip creates one
for the selected object instead of doing nothing. Value inputs are seeded from
the authored camera pose and refresh after camera drag/transform/inspector
edits, so moving the camera, scrubbing and pressing Add key records the new
pose into the clip. Scrub, graph key drag, Delete key and preview playback all
operate on the camera clip.

While a Timeline camera clip is active, **G/R/S** and camera inspector / pinned
card / lens edits write keys at the playhead instead of changing the authored
camera record, matching vector part keyframing. This works in Orbit view (the
selected camera frustum visibly moves; the authored base remains as a dashed
ghost) and in Camera view (the view itself moves and the authored ghost stays
in the overlay). In Camera view the camera eye
cannot project into its own view, so camera grab measures pointer scale at a
reference point in front of the camera (`modal.grabPivot`); rotate still pivots
around the eye and scale writes the FOV key. Inspector edits display the
sampled preview pose and write absolute camera position/rotation/fov keys.
Object inspector and modal key edits remain relative offsets from the authored
matrix; `Add key` auto-creation seeds neutral values for scale/opacity/visible
when inputs are untouched. Capture key writes position, rotation, fov, warp and orthoHeight at the
current playhead from the authored camera pose. Scrubbing or Play switches to
Camera view and previews through `state.cameraAnimationPreview`, a
non-destructive override used only while previewing; moving/rotating the
camera, editing lens fields or capturing a pose exits preview so the authored
camera edits normally. Preview playback has a deterministic
`advanceCameraAnimation(dt)` API and stops cleanly at the end of one-shot clips.
API: `createCameraAnimation`, `deleteCameraAnimation`, `saveCameraAnimation`,
`captureCameraKey`, `setCameraAnimationKey`, `setCameraAnimationTime`,
`playCameraAnimation`, `pauseCameraAnimation`, `stopCameraAnimation`,
`advanceCameraAnimation`, `cameraAnimationState`, `cameraAnimations()`.

### Runtime, Play and Lili playback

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


## Image export

The toolbar **Export** button opens a modal image exporter. It renders the
scene directly at the requested pixel size; it never resizes or reads pixels
back from the viewport.

- **Camera:** `Orbit view` uses the current orbit target/yaw/pitch/zoom/lens;
  `Scene camera` uses the camera object's matrix, lens, FOV and resolution
  aspect at the chosen output size.
- **Size:** arbitrary width and height, each 1–8192 px. Changing source resets
  the fields to a lossless default: orbit uses the viewport backing-store size;
  camera uses the camera resolution multiplied by the capped device pixel ratio.
  Both remain editable. A chain-link toggle sits immediately right of the two
  fields and is locked (pressed) by default: editing width updates height from
  the locked ratio (and vice versa), clamped to 1–8192; unlocking stops the
  link, and re-locking adopts the current pair's ratio.
- **Format:** PNG (lossless), JPEG (compressed), WebP (compressed), animated
  PNG sequence (ZIP), WebM (WebCodecs VP9/VP8) and MP4 (WebCodecs H.264).
  JPEG and WebP show a 1–100 quality slider; static PNG hides it. Choosing an
  animated format reveals Motion (Play simulation, a camera clip or an object
  clip), Range seconds and FPS. A Camera-source export preselects the active
  camera's selected/bound camera clip and its duration; changing the source
  switches to that source's preferred motion, while a manually chosen motion is
  preserved on reopen.
- **Background:** Transparent, Viewport gradient, White or Black. PNG and WebP
  preserve alpha. JPEG and MP4 have no alpha, so Transparent becomes White and
  the option is disabled.
- **Output:** one download named `<scene-name>-<source>-<width>x<height>.<ext>`; the scene name is sanitized for the filesystem. Bundle export uses `<scene-name>.setpiece.zip`.

The export path builds a fresh camera for the output dimensions and allocates a
fresh RGBA canvas per object, composites in the same depth/render-priority order
as the viewport, then encodes the result. For an animated export each frame's
camera is rebuilt from the sampled camera clip (`sampleCameraAnimation`) or, for
Play simulation, from the runtime `renderState` camera, and the same frame
camera is passed to both the retained WebGL2 session and the CPU compositor.
Camera clips can therefore be exported explicitly (`camera:<id>`), default for
a Camera-source video, or layered under an object clip. Editor-only overlays
are omitted:
grid, axes, page outlines, camera icon, selection boxes, transform constraints,
the axis gizmo and the export dialog itself. Orbit export is therefore a clean
render from the current orbit camera, not a screenshot of the editor.

For a scene the retained WebGL2 renderer can represent (no baked
clip/mask/filter documents, no fisheye, no intersecting non-parallel planes, no
Rendered-style material graph), export creates a detached WebGL2 canvas at the
requested output size, bakes each object/part layer once at its projected
export pixel budget (largest projected object * 1.1, at least 1024 px, part
layer buckets through 4096/8192), and draws retained quads/meshes per frame;
still and animated exports take the same accelerated path. Backgrounds
white/black/transparent use the WebGL clear colour, Viewport gradient composites
the GPU frame over the cached gradient canvas. Unsupported scenes fall back to
the exact CPU `renderExportCanvas` compositor (whole-export fallback if GPU
setup fails; a mid-export GPU failure restarts the encoding on CPU). The result
reports `acceleration: 'webgl2' | 'cpu'` and `timings.prepare`; the export
dialog shows `Preparing / Rendering i / N / Packaging` progress and export
yields to animation frames between frames so the browser stays responsive.
PNG sequence packaging uses fflate's asynchronous streaming zip (fallback
`zipSync`). There is no WebAssembly blob in the renderer; acceleration is the
retained WebGL2 texture/quad path plus the browser's WebCodecs encoder.

The same path is exposed as `window.__scene3d.exportImage({ source, width,
height, format, background, quality, motion, rangeStart, rangeEnd, fps, input,
onProgress })`, returning the encoded data URL and byte size (plus `blob` on
the internal result). `tools/shot.mjs` drives it with `--export-open`,
`--export-source`, `--export-size`, `--export-format`, `--export-quality`,
`--export-background` and `--export-file`.

## World settings: HDRI and lighting

The toolbar **World** button opens a popover that owns two optional parts of
the scene document (`world` in `scene.json`, normalized by
`engine/src/scene-schema.js`):

- **HDRI Environment**: an equirectangular `.hdr` (Radiance RGBE, flat or
  scanline RLE), `.exr` (OpenEXR scanline uncompressed/RLE/ZIPS/ZIP), or
  ordinary equirectangular PNG/JPEG/WebP image, stored as a normal project
  asset (`world.hdri.asset`). Controls: asset Clear, **Lighting intensity %**,
  **Background opacity %**, Rotation in degrees, Show HDRI background in
  Rendered, and HDRI lights the scene automatically. Lighting intensity and
  background opacity are independent: both default to 100%, accept values
  above 100%, and background opacity 0% hides the sky entirely while the HDRI
  still lights the world. Sub-100% background opacity blends the sky over the
  normal viewport gradient; above 100% brightens the cached sky before
  tonemapping. The environment is kept only as derived data
  (`worldEnvironment`, SH caches, background canvas); the document stores the
  asset reference and the authored controls. `hdri.lighting` switches only the
  automatic image-based lighting; material-graph **Environment (HDRI)** nodes
  still sample the same environment independently.
- **Lighting**: off by default, so Rendered mode is unlit and matches the
  source vectors exactly. When on it has Exposure, Ambient colour/intensity,
  HDRI light strength, Emitter strength, and a list of world lights. Add
  Directional, Point or Spot lights from the panel; each card edits enabled,
  name, type, colour, intensity, direction (`x/y/z` for directional and spot),
  position, target, range, cone angle and softness. Up to eight world + emitter
  lights are packed into the shared uniform block. `window.__scene3d`
  exposes `worldState()`, `loadWorldHdriFromUrl()`, `setWorldLighting()`,
  `addWorldLight()`, `updateWorldLight()`, `removeWorldLight()` and
  `updateHdriSettings()` for checks and scripted setup.

### HDRI sky

`engine/src/hdr.js` decodes Radiance RGBE and common scanline OpenEXR files
into linear float RGB, and exposes equirectangular bilinear sampling,
9-coefficient real spherical harmonics (raw radiance and Lambert-convolved
irradiance) and an ACES-tonemapped sRGB sky raster. OpenEXR decoding is
browser-safe (zlib through standard `DecompressionStream('deflate')`),
supports NONE/RLE/ZIPS/ZIP scanline blocks, HALF/FLOAT/UINT channels, RGB or Y,
dataWindow offsets and line ordering, and downsamples to the same 2048x1024
environment budget as bitmap HDRI. Tiled, deep, multipart, PIZ, PXR24, B44 and
DWA EXRs are rejected with a readable message; a RLE block that some writers
predict/reorder is detected by a plausibility check. `decodeHdrEnvironment`
handles both `.hdr` and `.exr`; the editor, runtime and Lili renderer use it
before the LDR bitmap fallback. The editor requests a 1024x512 canvas once per asset/rotation/intensity/
exposure and caches it in `state.worldCaches`; `drawHdriBackground` draws that
cached panorama with two tiled `drawImage` calls, so camera orbit only transforms
a cached bitmap. **The editor backdrop stays the neutral workspace gradient.** In
Rendered mode the sky is drawn underneath the artwork (the grid/page outlines
are hidden in Rendered) and in Rendered viewport exports (`background: viewport`); Editor mode and explicit
transparent/white/black exports never draw it. Rotating the HDRI shifts the
sampled direction and the cached sky together so environment lighting and the
visible sky agree.

### Lighting model

`engine/src/lighting.js` is the single model used by the CPU oracle, the
WebGL2 vertex/fragment shaders, the material graph compiler and export:

- ambient + HDRI spherical-harmonic irradiance + up to eight
  directional/point/spot lights; point/spot use inverse-square attenuation over
  `range`, spot uses `coneAngle`/`penumbra`; material emitters append point
  lights derived from the graph's Emission output and `emitterStrength`.
- diffuse Lambert + Blinn-Phong specular driven by roughness/metallic. The
  lighting factor is **not** clamped before multiplying the albedo, so a bright
  HDRI or key light raises a dark surface instead of washing it to white;
  exposure is applied at the end.
- Lighting math uses a gamma-2 approximation (`c*c` decode, `sqrt` encode)
  consistently in CPU and GPU. Exact sRGB `pow` per channel measured 26 FPS on
  SwiftShader; sqrt/c*c keeps lit retained frames at 59-60 FPS and makes CPU
  and GPU agree closely.
- Retained WebGL2 has **separate unlit and lit programs**. Unlit uses the
  original shader unchanged (source vectors stay exact and fast). Lit quads and
  meshes evaluate `lightingFactor` in the **vertex shader** (tiny vertex counts)
  and perform only `sqrt(texture^2 * v_light + emission^2)` in the fragment
  shader. Per-fragment lighting was 29 FPS on SwiftShader for the 1280x800 logo;
  vertex lighting measured 60 FPS. Quads use the model's +Z normal, meshes use
  vertex normals (voxel/extrusion/map-material paths all work).
- Scenes with graph materials or other CPU-only effects keep the legacy
  compositor; `shadeCanvasPlane` ray-casts each visible pixel onto the entry
  plane and applies the same CPU oracle, and the CPU material mesh rasterizer
  shades in its pixel loop. CPU vs retained lit rendering measured 2.23 % of
  pixels changed, mean 7.76 levels on the logo probe.
- WebGPU retained has no lit shader; when lighting is enabled an Auto/WebGPU
  editor session falls back to the lit retained WebGL2 path. CPU mode, the
  scene editor, image export, `runtime/runtime.js` and the Lili renderer plugin
  all consume the same prepared lighting data.

World snapshots/undo include `world`; HDRI asset bytes enter the project
manifest/files and load back before the live scene is replaced. `world-check`
measures: Editor/HDRI-hidden equality 0 px; Rendered HDRI background 98.92 % of
a background patch changed; rotation pans 98.86 %; lighting changes 157,415 px
(mean 37.1); direction changes 157,454 px (mean 66); disabling lighting restores
0 px difference; automatic HDRI lighting changes 157,465 px (mean 82.8);
emitter strength 4 vs 0 changes 37,982 px; Rendered viewport export includes the
HDRI (100 % of the background patch vs Editor export); runtime lit vs unlit
changes 84,955 px; continuous rendering measured 60 editor / 60 Rendered HDRI /
59 lit FPS.

### Block light, shader packs and ray tracing

The World popover also owns `world.shaderPack` and `world.raytracing`.
Voxel emitters feed `engine/src/voxel-light.js` (vanilla luminance table,
descending BFS block light and sky light, coloured light, packed per-vertex
flags) and appear on non-voxel objects as ordinary point lights; with lighting
enabled the voxel probe visibly glows around glowstone/lava (invariant 229).
Upload a `.zip` OptiFine/Iris shader pack through `#world-shader-pack-file`;
the archive is parsed and preprocessed by `engine/src/shader-pack.js`, stored as
a normal `application/zip` project asset, and rendered by
`runtime/shader-pack-gl.js` through the pack's deferred/composite/final chain
(invariant 230). **Enable ray tracing** is off by default, persists in
`scene.json`, and when enabled in Rendered mode runs a deterministic WebGL2
voxel DDA pass for directional shadows and reflected voxel colour
(`engine/src/voxel-raytrace.js`, invariant 231); `Traced reflections` and
`Traced shadows` are independent toggles. `window.__scene3d` exposes
`loadWorldShaderPackFromUrl()`, `setWorldShaderPackEnabled()`,
`clearWorldShaderPack()`, `setRaytracing()` and `worldState()`, whose
`shaderPack` / `raytracing` blocks report loaded pack, pass list, errors and
ray-tracing volume/draw stats.

## Material graph v2: generalized outputs and composites

The original graph exposed one task-shaped Surface wave/Water surface node and
a Material output with only Color, Alpha and Height. It is now a small general
catalogue (`app/graph/nodes.js`) over generalized primitives:

- Inputs: Texture coordinates, Surface position, Surface normal, Environment
  (HDRI) (Radiance/Irradiance outputs), Time, Value, Object property, Color,
  Vector.
- Patterns: Perlin noise (1-4 dimensions, Scale/Detail sockets and controls),
  Voronoi, Voronoi edges, Checker, Linear gradient.
- Math/colour/vector: Math (add/subtract/multiply/divide/min/max/pow/mod/sin/
  cos/abs/sqrt/floor/fract/clamp), Map range (all bounds sockets), Mix value,
  Vector math (add/subtract/multiply/divide/cross/dot/normalize/scale), Color
  ramp, Mix color, Brightness/contrast, Hue/saturation, Invert, Combine vector,
  Split vector, Vector to color.
- Material output sockets: **Surface** (colour), **Alpha**, **Emission**
  (colour), **Offset** (vec3, normalized local object extents; zero = unchanged,
  ±1 = one primitive extent along that local axis), **Normal**, **Roughness**
  and **Metallic**. The old scalar `height` input exists only when loading an
  old document (hidden legacy socket; scalar height maps to `(v-0.5)*2` on
  Offset Z), so existing scenes still render. There is no Height button in the
  new output node. Offset is compiled to a vec3 GLSL expression and consumed by
  the displaced-surface mesh; X/Y/Z are all evaluated (tested exactly).
- Emission drives both the emissive surface colour and a world point emitter
  from the graph's average Emission sample; the object's own graph preview
  excludes its own emitter to avoid feedback. An Environment node samples the
  world HDRI regardless of the automatic-lighting toggle, so HDRI light can be
  shaped by nodes (tested via `env-glow` + an emissive plane).

### Composite nodes

Task-shaped wrappers are now ordinary editable subgraphs: `Surface Wave`
(crossing sine waves built from Math/Combine/Split primitives; outputs Height
and Offset) and `Water Surface` (flowing noise/colour built from Noise, Map
range, Mix color and Math primitives). Each definition stores only
generalized primitives plus explicit `inputFloat/inputVector/inputColor` and
`outputFloat/outputVector/outputColor` port nodes. The old `wave` and `water`
primitive kinds are hidden legacy evaluators for old projects only.

- **Add menu → Composites** lists built-ins and document composites plus
  **New composite (empty)**. Creating one adds a wrapper over an editable
  input→output subgraph.
- **Group** wraps selected primitive nodes into a new composite: boundary
  connections become typed input/output ports, internal nodes/connections move
  into the definition, and external wires reconnect to the wrapper. Material
  output and existing composite wrapper nodes are excluded so nesting stays
  explicit rather than silently unsupported.
- **Edit composite** (toolbar button, node Edit button, or double-click on a
  composite node) opens its primitive subgraph with a `Material graph / Name`
  breadcrumb and Back button. Primitive Input/Output port nodes are available
  in the Add menu while editing; editing a built-in stores an override in
  `graph.composites` on the document, serialized with the object graph and
  preserved by scene snapshots/projects. Templates use composites but contain
  no legacy wave/water nodes. `Cartoon Water Simulator` drives its top-surface
  displacement through `Surface Wave.offset → Material output.Offset`;
  `Environment Glow` uses `Environment (HDRI)` to produce emission.
- Graph previews compile with `compileGraphOutputs`/`compileGraphShader` and
  receive a lighting/surface context from the target object; CPU fallback uses
  the same evaluator/composite expansion. `world-check` pins the Surface Wave
  expansion to the closed-form primitive formula, composite editing/override,
  grouping, empty-composite creation and snapshot persistence.


## Render priority

Every scene object has an integer `renderPriority`, default 0, edited through
the inspector's **Render Priority** field. It is a compositor order override,
not a depth or z-buffer:

- Sorting is priority ascending first, then the usual far-to-near depth.
- A higher priority therefore paints later and overlaps lower-priority objects
  even when it is farther from the camera.
- Equal priorities preserve normal painter order. Negative values are allowed.
- The field is hidden for the camera object and included in undo history and
  `measure()`.
- Priority does not bypass near clipping, the 360 front/back rule, or per-object
  layer composition; it only decides the order in which whole objects are
  composited.

`tools/shot.mjs --priority=<n>` sets it on the selected object for screenshots.

## Face camera

Every scene object has a **Face camera** block in the inspector: independent X,
Y and Z toggles plus **All** and **None**, and a **Track with** choice.

- **Active view** (default): in orbit view the object follows the orbit camera;
  in camera view it follows the scene camera. This is the interactive editing
  behaviour.
- **Scene camera**: always follows the scene camera object, even while the
  viewport is in orbit mode. Orbit navigation does not move that object. The
  camera's **eye position** matters, not just its rotation.
- X tracks the vertical angle to the camera eye, Y tracks the horizontal angle,
  and Z tracks camera roll. Yaw uses `atan2`, so it stays continuous through
  the rear; pitch is `asin`-bounded to ±90; roll comes from the camera's
  projected up vector. Unselected angles keep the object's authored rotation.
  Enabling all three aims the object's front at the eye (a point-at billboard),
  with the camera up as the roll reference.
- Translating the tracking camera therefore changes orientation. A camera
  rotation with no position change does too, because the eye direction changes
  with rotation around the camera position.
- The face rotation is a **display transform**. `object.matrix` is not mutated,
  so toggling off restores the authored transform exactly, and position/scale
  remain untouched.
- Rendering, page outlines, selection outlines, picking and export use the
  display matrix. Base world bounds, alignment, scene framing and the camera-fit
  selection remain in authoring space. `measure()` also reports the current
  `displayMatrix`
- Each toggle or mode change is one undo entry. `measure()` reports
  `faceCamera: { x, y, z, mode }`.
- API: `window.__scene3d.setFaceCamera(id, { x, y, z, mode })`; screenshots:
  `--face=xy[z] --face-mode=active|camera` (`camera` is the Scene camera button).

## Raster images and drop import

The scene editor accepts raster files through the sidebar **Image** button or by
dragging files anywhere over the viewport. PNG, JPEG, WebP, GIF (first frame),
BMP, AVIF and other formats Chromium can decode are converted to an RGBA raster
through a canvas; SVG files are parsed through the normal vector path.

A dropped raster becomes a synthetic one-image SVG document:

```svg
<svg width="W" height="H" viewBox="0 0 W H">
  <image href="drop-raster-objectN" width="W" height="H"/>
</svg>
```

The file is decoded **before** `buildScene`; the raster is then returned by the
synchronous `decodeImage` hook for that href. This reuses the existing image
command, 3D plane unprojection, clipping and paint paths instead of adding a
second object type to the renderer. The object is marked `kind: 'raster'` and
shows `IMG` in the Scene list.

Display dimensions are capped at 720 px on the longest side; the backing raster
is bounded by 8192 px on the longest side and a 24 MP budget. The natural
aspect ratio is preserved. Images are placed
to the right of the current scene radius with a proportional gap, then the whole
scene is framed. Multiple files are inserted in one row and form one undo step.

The drop overlay is active only for file drags (`DataTransfer.types` contains
`Files`), accepts several files at once, and reports unsupported files in the
badge. Auto-placement uses `sceneBounds().center + radius`; `sceneBounds()`
returns centre/radius, not a min/max box.

`tools/shot.mjs --drop-image=<path[,path]>` synthesises a real file drop for
screenshots and tests.

## Modal snapping

While a `G`/`R`/`S` modal transform is active, holding Ctrl (or Cmd) snaps
the live value:

- Move: 1 world unit per component.
- Rotate: 5 degree increments.
- Scale: 0.1 increments in the scale factor.

Snapping is computed from the transform's starting matrix and pointer, not from
the previous snapped frame, so releasing and re-holding Ctrl does not drift.
It works with or without an axis lock; with an axis lock only the projected
amount along that axis is non-zero. The modal HUD shows the active snap step.
`tools/shot.mjs --modal-ctrl` holds Ctrl during its synthetic drag.

## Undo / redo

The scene editor keeps a bounded undo stack (100 entries). `Ctrl/Cmd+Z` undoes,
`Ctrl/Cmd+Shift+Z` or `Ctrl+Y` redoes, and the toolbar has Undo/Redo buttons
that disable when their stack is empty. A new edit clears the redo stack.

A history entry is a logical snapshot, not a serialized SVG or render tree:
object records keep their parsed `scene`/`renderScene`/texture references and
only the matrix is copied; the camera matrix, lens settings and resolution are
copied. This makes undoing a delete cheap and keeps the stack small.

Recorded commands:

- `G`/`R`/`S`: snapshot at modal start, commit on Enter or click, discard on
  Esc or right-click.
- Copy/paste: Ctrl/Cmd+C stores the current `selectedIds` as logical object
  records (documents, scenes and textures are shared references, never copied
  pixels), Ctrl/Cmd+V inserts them offset by 8 % of their own size, keeps each
  copy in its source group and selects every copy. One paste is one history
  entry. The selection is the same array whether the rows were clicked in the
  viewport or in the outliner, so both work.
- Inspector position/rotation/scale/render priority/FOV/resolution/lens
  changes, reset transform, add object, delete object, align, distribute,
  rearrange, remove overlaps, camera fit to selection.
- Camera-object axis snapping. Orbit-view snapping is navigation and is not
  recorded.
- Structural undo (add/delete) also restores the previous camera view, because
  the command itself re-framed the scene. Transform undo leaves the current
  view alone so orbiting after an edit does not get rewound.

Not recorded: orbit/pan/zoom, `Home`, `Frame camera`, and the live FOV/warp
sliders. Those are navigation or continuous adjustments; adding them would
make every drag or slider tick a history step.

`window.__scene3d.undo()`, `redo()` and `historyState()` expose the stack for
tests. `tools/shot.mjs` has `--edit-position`, `--undo`, `--redo`,
`--delete-selected`, `--shortcut-undo` and `--shortcut-redo` for screenshots.

## Viewport navigation gizmo

The scene viewport has a Blender-style orientation gizmo at its top right. It
projects the six world-axis directions through the current camera rotation:
positive axes are labeled X/Y/Z with colored balls, negative axes are hollow
dim balls. The world axes are not scene geometry, so they stay correct under
every lens, including the 360 fisheye.

Clicking a ball animates the view to that axis over 500 ms with cubic
ease-in/out:

- Orbit mode sets `state.view.yaw`/`pitch` from the requested eye offset and
  keeps the target, distance and zoom.
- Camera mode orbits the camera object around the scene centre at its current
  distance and looks at the centre. Rotating it in place was rejected because
  it pointed the camera into empty space whenever it was not already centred.
  Its world rotation is quaternion-slerped and its eye follows a great circle,
  so clicking the opposite axis does not pass through the scene.
- Top and bottom views use ±Z as the up vector. With world Y up the basis is
  singular there; using +Z when looking down and −Z when looking up keeps +X
  screen-right instead of mirroring the view.
- Any view input cancels an in-flight snap. The tween renders at 0.7 quality
  while moving and forcibly upgrades the queued frame to full quality at the
  end; without that, the minimum-quality rule could leave the final frame soft.

`window.__scene3d.alignAxis('x', 1)` is the programmatic form. The gizmo's
`pointerdown` handler uses the same path, and `tools/shot.mjs` exposes both
`--align=x+` (call the API) and `--gizmo-click=x+` (click the actual ball) for
screenshots. `--target=x,y,z` pans the orbit target when reproducing axis or
viewport framing cases. `--wait=<ms>` captures mid-animation.

The default world view is the horizontal XZ floor at y=0 only; the XY backdrop
and YZ side wall are off. The switches are separate: `state.gridFloor`,
`state.gridBackdrop` and `state.gridSide`, exposed through
`window.__scene3d.setGridPlanes({ floor, backdrop, side })` for a future View
menu. `setGridWalls(true)` still enables both vertical planes. The axes remain
visible.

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


## Voxel Studio

Clicking a `kind: 'voxel'` object with the **Edit** mouse tool enters a focused
voxel editing mode inside the scene editor. Selecting any voxel in the Scene
list also shows an **Edit Voxel** button in the inspector; both routes use the
same studio. Creating one is a dropdown choice: the sidebar Add row has one
object dropdown and one Add button. Its groups are `Assets`, `Primitives`,
a plain `Image…` option (opens the image picker), and a `Voxel` category with
`From file…` and `Blank`. There are no separate Image/Voxel buttons.
`Voxel > Blank` adds an empty 8×8×8 voxel (cell size 1, a six-swatch starter
palette, zero cells) and opens Voxel Studio immediately, since an empty volume
has no mesh to click in the scene. The studio draws a faint bottom-cell grid
for an empty volume; a ray that misses occupied cells falls back to that grid
plane and the volume entry faces, so the first block can be placed anywhere in
the blank box and the same virtual targets fill holes in sparse volumes.
Scene picking and `voxelRaycast` remain exact and never use the virtual grid.
It uses the same scene document, history, project save and renderer; SVG part
editing on Edit is unchanged.
While active, every other object, scene grid/axes, page/selection outlines,
triggers, colliders and camera wireframes are hidden (only the edited volume
and its studio overlays render), the normal sidebar/toolbar/mouse-mode strip
and workbench are hidden, and the studio top bar + panel + palette replace
them. Right-drag orbits, middle-drag/Shift-right-drag pans, wheel zooms and
`Esc`/Done exits, restoring
the saved camera view, selection, selected parts and editor layout. Play must
be stopped before entering.

The toolbox uses tool approximations rather than text commands:

- **Brush:** cube / sphere / cylinder / diamond shapes (Cube at size 0 is the
  default single-cell brush); Size slider 0..16 plus a 0..32 numeric input;
  modes Place / Erase / Paint / Apply block / Smooth; Placement Automatic,
  Only while moving or Single per click; Speed slider 5..200% plus a
  0.1..10000% numeric input. Smooth is a WorldEdit-style Y-up heightmap brush:
  it samples column tops inside the brush radius, blurs them with four 3x3
  Gaussian passes, and raises/lowers each column toward the averaged height
  while keeping its own top block colour/shape; flat terrain is a no-op,
  non-wall faces still raycast the cursor, the hover preview marks the surface
  footprint in cyan, and one drag is one undo step. Speed applies only to
  holding Automatic still on a quadratic curve anchored at 100% = 12 stamps/s:
  5% = 0.03/s (one stamp every ~33 s), 25% = 0.75/s, 50% = 3/s, 200% = 48/s,
  capped at 1200/s for high numeric inputs. Multi-cell Place stamps record
  newly created cells and ignore them as targets for a 350 ms timer while
  moving, so a sphere stroke passes over its own fresh dabs instead of
  building a view-direction tendril; pausing lets you double back onto them,
  and the brush panel's `Ignore (ms)` row (0..10000, persisted) configures
  that delay (0 disables it). Pointer movement is
  never throttled: Automatic and Only while moving resample the screen ray
  and stamp every new face immediately, even inside one fast mouse move. A
  plain click stamps one block at the clicked face in all modes (Only while
  moving and Single stop there; single-cell Automatic pours on). Single per
  click ignores drag movement; Speed is disabled in Only while moving and
  Single. Shift temporarily swaps Place and Erase, one stroke is one undo
  entry. Right-drag orbits; Alt/middle/Shift navigation matches the editor.
  Large brushes draw analytic shape ghosts once they pass the cell-ghost
  budget (sphere radius 6, cube/cylinder 5, diamond 8) and space drag centers
  by half the radius so a radius-8 stroke does not generate overlapping
  thousand-cell footprints on every 3 px sample.
- **Shapes:** box (solid / hollow / walls), sphere/ellipsoid, cylinder (X/Y/Z
  axis) and 3D voxelised line. Every shape uses the same press-drag-release
  gesture in either Corners origin (two opposite corners) or Center origin
  (stretch symmetrically from the clicked centre); release places, Escape or
  right-click cancels. Box and cylinder sizing come from the drag bounds rather
  than fixed radius/height inputs. Sphere and cylinder generators fill the
  inclusive bounds (`sphereBoundsCells`, `cylinderBoundsCells`).
- **Select:** live drag box selection or Magic wand (connected same-colour
  cells). Shift-drag / Shift-click adds another region; Alt-drag / Alt-click
  subtracts. Multi-selection is `kind: 'multi'` with a `regions` list, and
  Select all / Clear, Fill (current block shape + colour), Replace colour,
  Delete, Copy / Cut / Paste (click a surface to place the clipboard), Stack
  clipboard along X/Y/Z with a count, Rotate 90° around Y and Flip X/Z operate
  on the union. Fill has three modes: Solid (interior), All walls (six bounding
  faces), or Selected walls with six toggle buttons (−X/+X/−Y/+Y/−Z/+Z) so a
  box corner, edge or single face can be filled without filling the rest. The
  wall mode uses each selected box (or the bounds of a Magic-wand selection);
  the pure helper `selectionFillCells` deduplicates wall unions and refuses
  operations above 262,144 cells. Every selection region box and the active
  drag anchor are drawn on the overlay.
- **Paint:** voxel paint (sphere brush with the same 0..16 slider + 0..32
  numeric size input, keeps block shape), face paint (writes a per-cell face
  colour override) and eyedropper.
- **Bounds:** a topbar `Bounds…` button opens Size XYZ, Minimum size XYZ,
  per-axis Keep side fixed anchors (`-X/Center/+X`, etc.), Infinite walls and
  Auto-grow settings. Anchors keep the chosen plane fixed in world space when
  resizing the opposite side. Infinite walls (default on) locks a stroke to the
  boundary wall it started on, letting it continue past the bounds and behind
  other walls; solid non-wall faces never lock and always follow the hovered
  surface. Turning it off restores finite wall hits.
  Fixed bounds (Auto-grow off) clip edits/previews and disable Outside boundary
  and Trim; minimum size clamps manual resizing and Trim. Bounds settings
  undo/redo and persist in scene.json.
- **Preview:** hover and drag previews draw a depth-sorted translucent ghost
  solid from exposed preview-cell faces (selection drags draw dashed region
  boxes); the sphere brush covers the former dedicated Sculpt raise/lower
  gesture, so the redundant Sculpt tab and panel are gone.
- **Block shape:** Cube, Slab (bottom), Slab (top), and Slope with height
  1/4, 1/2, 3/4 or 1 and rise direction +X / −X / +Z / −Z. Slopes are wedge
  prisms; slabs are bottom/top half blocks. `voxel-shapes.js` defines canonical
  +X wedge geometry and rotates it for every direction. The schema stores a
  compact `s` code on non-cube cells (`slab`, `slab_top`, `slope:+x:2`), while
  cube-only volumes remain byte-compatible with previous files.
- **Palette:** palette swatches select the active colour; color picker changes
  it; Add appends a palette slot; Recolour edits the selected slot in place.
  Painting with a new hex adds it to the palette automatically.
- **Mirror X/Y/Z:** mirrors brush/shape cells across the current volume box;
  mirror planes are drawn on the overlay. **Trim** removes empty border while
  compensating the object matrix so voxels stay fixed in world space.
- **Undo/Redo:** toolbar buttons, Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or +Y).
  A brush drag computes cells from its start snapshot and commits once on
  release; edits never touch the authored scene during pointer movement.

### Object list context menu

Right-clicking any object row (including SVG parts, planes, cubes, rasters,
voxels and empty blank voxels) opens a fixed-position context menu regardless
of the active mouse tool. It offers:

- **Edit Voxel** for `kind: 'voxel'` objects. It reopens an empty voxel whose
  mesh cannot be clicked in the viewport; this is the reliable entry path when
  the object is invisible. The inspector's **Edit Voxel** button does the same
  for the selected object.
- **Rename** (same inline editor as double-click), **Duplicate** (Ctrl/Cmd+D),
  **Hide/Show**, and **Delete** (Del, danger styling). Duplicate and Delete
  act on the current selection, so right-clicking an unselected row selects it
  first while right-clicking inside a multi-selection keeps the group; both
  are one undo step. Duplicate shifts the copy by 8 % of its size like paste,
  shares immutable document/voxel data, keeps its outliner group and selects
  the copy.
- Escape or a pointer press outside the menu closes it. The list is not closed
  by a scroll event from revealing a clicked row, which otherwise ate the menu
  immediately when right-clicking an off-screen item.
- **World-view right-click uses the same menu.** Right-clicking an object in the
  viewport picks it through the active backend (retained WebGL2/WebGPU pick or
  CPU per-pixel alpha, respecting click-through transparency) and opens the
  same Edit Voxel / Rename / Duplicate / Hide / Delete actions. Right-clicking
  empty viewport space opens a menu with only the world-view **Add object**
  item. Hovering Add object expands a submenu beside the menu whose groups and
  options are built directly from the sidebar Add dropdown (`Assets`,
  `Primitives`, `Image…`, `Voxel > From file…/Blank`), including the file picker
  and blank-voxel paths; the submenu flips left or clamps vertically near a
  viewport edge and stays open while the mouse moves right into it. The list
  menu never shows Add object. Picking for the world menu stays exact: the
  retained renderer's rectangular `pickByBounds` fallback is only used for
  shape planes, never for voxels/SVGs whose bounding box covers empty pixels,
  so right-clicking empty space inside a large voxel's bounds still offers Add
  object only.
- **Cameras are right-clickable too.** Camera rows show Make active (when not
  active), Rename, Duplicate and Delete (when more than one camera), plus the
  world-view Add object submenu when opened from a visible camera icon. Camera
  icons in the viewport use the same hit test as double-click selection and
  open the camera menu instead of an object/empty-space menu. Rename uses the
  inline row editor, Duplicate selects the copy and Delete refuses the sole
  camera; each command is one undo step.

### Voxel data, auto-grow and rendering

- `engine/src/voxel-edit.js` is pure and zero-dependency. Volumes are edited
  immutably: every operation returns a new volume object and optional
  `localOffset`. The WebGL2 retained cache keys on volume identity
  (`cached.volume === object.voxel`), the CPU cache is a WeakMap keyed by the
  same object, and the CPU per-object render cache key includes
  `voxelVolumeDigest(volume)`; replacing the volume therefore rebuilds both
  paths without stale textures. `historySnapshotKey` uses the same content
  digest (dims, cellSize, palette, every cell + shape, face overrides), so a
  recolour that keeps the same cell count still registers and undoes.
- Placing outside the current grid auto-grows to fit. Existing cells are
  shifted into the new local origin and the object matrix is post-multiplied
  by the compensating translation from `growVoxelVolume`, keeping every old
  voxel's world-space position fixed. `Trim` applies the inverse shrink. The
  pure check verifies world positions across a rotated/scaled object matrix;
  the browser check verifies the allocated world AABB grows only on the
  placement side.
- `voxelMesh` preserves the exact previous cube-only path and face counts
  (railing 672 faces unchanged). Mixed volumes cull cube faces against cube
  neighbours and partial boundary faces against full cube neighbours; partial
  shapes emit their own convex faces. Slabs emit half-height boxes; slopes
  emit a canonical right-triangle prism with rotated normals/vertices.
- `voxelRaycast` tests partial shapes with a convex face-plane intersection
  after the DDA enters a cell, so a ray through the empty half of a slab cell
  misses and a ray hits a slope's wedge surface at the correct height/normal;
  cube-only raycasts use the original fast DDA path.
- `collision.js` expands each voxel cell through `shapeBoxes`: slabs collide
  as half-height boxes and slopes as four stair strips for the existing box
  character controller. The pure check lands an actor on a slab at half height
  (y=5 for a 100-unit cell).
- The retained WebGL2 backend stays active for voxel objects (one mesh draw),
  and `engine/src/voxel-shapes.js` is in the Lili vendor manifest so exported
  projects and the runtime resolve the new module.
- **Boundary drawing:** the studio topbar exposes Boundary Inside / Outside /
  None (default Inside) plus a Walls first toggle (default off). Boundary hits
  exist only when the ray misses occupied cells: Inside uses the AABB exit
  (far) face — the ~3 walls whose inside faces look at the camera — and places
  or selects the boundary cell inside the grid with no growth; Outside uses the
  AABB entry (near) face — the ~3 walls whose outside faces look at the camera
  — and places/selects one cell outside the grid, growing the volume with the
  usual local-offset compensation; None disables boundary hits while occupied
  cell faces keep their normal raycast path. Walls first swaps that order so
  boundary walls are always considered first (except when the mode is None),
  letting a wall win even with occupied blocks along the ray. Both fields are
  saved per voxel object as `boundaryMode` and `boundaryWallsFirst`; the scene
  normalizer defaults missing values to inside/off, history keys include both,
  and reloading a project/re-entering the studio restores the controls and
  hover behavior.

### Voxel editing performance

Large block counts hit several separate bottlenecks; each is addressed rather
than hidden behind a preview resolution drop:

- **Meshing:** `voxelMesh`/`voxelMeshPacked` use padded numeric cell keys, a
  dense `Uint8Array` occupancy grid for volumes under 3M padded cells (with a
  Map fallback for huge sparse coordinate spaces), cached shape faces and
  triangle-fan indices, two passes that allocate typed arrays once, and a
  per-volume WeakMap result cache shared by the stats panel and both renderer
  paths. `voxelMeshPacked` writes the backend's 12-float interleaved layout
  directly; `backend-webgl2.uploadPackedMesh` uploads it with no second
  full-size array or copy loop. Measured dense benchmarks: 60,000 cells /
  9,800 faces fell from 117.9 ms to 10.2 ms (11.5×); 12,000 sparse cells /
  72,000 faces fell from 219.2 ms to 36.9 ms (5.9×); 30,000 sparse cells /
  180,000 faces fell from 289.5 ms to 73.1 ms (4×). A 4,368-cell mixed volume
  builds in ~17 ms.
- **Sparse edits:** `placeVoxelCells`/`eraseVoxelCells`/`paintVoxelCells` use
  numeric packed keys and keep unchanged cell objects, replacing or merging
  only affected cells instead of cloning a string-keyed Map of the whole
  volume. Shared immutable cell objects cut a 32³ dense click from 27 ms to
  ~4-11 ms; `growVoxelVolume` preserves the already-sorted order instead of
  sorting again. Selection fills are bounded at 262,144 cells.
- **Greedy meshing:** large all-cube volumes (≥1024 cells; smaller probes keep
  their exact per-face counts, including the 672-face railing) merge coplanar
  same-colour faces into rectangles. The operator's 67,629-cell Voxel Test
  Project drops from 20,268 faces / 40,536 triangles to 7,508 quads / 15,016
  triangles in the full mesh (7,777 quads when split into 32³ chunks). Chunk
  meshes are cached per immutable volume by a bounded LRU (4), not an unbounded
  WeakMap, so history snapshots cannot retain dozens of multi-MB meshes.
- **Incremental chunks + fast retained path:** large all-cube volumes render
  from 32³ chunk meshes combined into one GPU buffer and one draw call per
  object. `voxel-edit.js` tags edited volumes with a base token and touched
  cells (or `all` after resize/Trim/paste); the retained renderer rebuilds and
  re-uploads only dirty chunks (plus face-adjacent chunks at a chunk border) and
  memcpy-concatenates the cached chunk arrays, while unchanged chunks keep their
  packed data. A 96×96×8 solid volume edits with 1 of 9 chunks rebuilt.
  `voxelVolumeToken`/edit metadata live in WeakMaps with numeric tokens so old
  volumes are not retained. Voxel rays binary-search the sorted cell list
  instead of rebuilding a string occupancy Map per hover (~25 ms to <1 ms on
  67k cells); `voxelVolumeDigest` hashes content inline into a compact 64-bit-ish
  string rather than serializing megabytes of cells into history. The retained
  mesh path keeps the standard unlit vertex-colour shader and double-sided
  rendering: a fast-only-position/colour shader and voxel backface culling were
  tried and reverted because they saved almost nothing on the 60 FPS main view
  while risking driver/interior-view regressions. A stale cached backend module
  is tolerated by falling back to the standard attribute upload, and the dev
  server sends `cache-control: no-store` so mixed-version module caches cannot
  break voxel rendering again.
- **Interaction:** pointermove gestures coalesce to one interpolated edit per
  animation frame; pointerup flushes the final cell synchronously. Palette DOM
  rebuilds compare a palette signature, and face-count stats are skipped while
  a stroke is active and refreshed after the render frame has cached mesh stats.
  Brush-sized place/erase/paint use binary search + splice on the sorted cells
  instead of scanning a 67k-cell list. In the browser probe a 16³ (4,097-cell)
  solid fill took 6.9 ms, a brush place 2 ms on pointerdown and 0.8 ms on
  pointerup. On the 67,629-cell test level under software WebGL2: continuous
  view 60 FPS (before these changes 30.7), orbit drag 59.5 FPS, and Studio
  ~42–48 FPS on its wider 1280 px canvas where the empty-studio ceiling itself
  is 58.5 FPS; a large-block edit's full frame fell from ~129 ms to ~35 ms,
  with ~5 ms pointerdown / ~10 ms pointerup. Remaining limit: mixed-shape
  volumes and auto-grow/paste paths still rebuild the whole mesh; combining
  chunks re-uploads the concatenated buffer (~2 MB for the test level) rather
  than using per-chunk `bufferSubData`; very sparse 100k+ face volumes still
  pay exposed-face O(n) work.

Measured by `tools/voxel-edit-check.mjs` (315 assertions): cube mesh
6 faces/12 triangles/36 vertices; slab 6/12; wedge 5/8/24; mixed cube+slab
culling gives 11 faces; a 4,368-cell mixed volume (4,697 faces, 9,364
triangles) builds its full mesh in ~30 ms; browser studio entry isolates the
railing (render entries `['railing']`), stays on retained WebGL2, places a
slab with auto-grow, undoes/redoes it, paints a same-cell-count colour edit and
undoes by digest, places a `slope:-x:2` cell, drags every shape in corner and
center origins with live previews, runs mirror, face paint, box/multi-region
selection, copy/paste/rotate, sphere brush raise/erase, eyedropper, magic wand,
stack, palette add/recolour, Automatic continuous hold and Only-while-moving
placement, unthrottled fast-move face stamping at 5% speed, quadratic
speed scaling (5% = 1 click, 100% 12/s, 200% 48/s) plus self-hit
timer hold/drag/double-back checks, fixed-bounds clipping, manual bounds
resize/minimum/anchors/undo/redo, studio framing shortcuts, one-step
drag-stroke undo, right-drag
orbit without edits, restores the camera/6 entries on Done, and round-trips
slab/slope shapes through scene snapshots. It also checks the redesigned Add
row (single Add button, Image option, Voxel category with From file/Blank, no
#add-image or #add-voxel buttons), creates a blank 8×8×8 voxel through
`Voxel > Blank`, verifies the studio opens isolated on it with 0 cells, places
the first cell through the virtual grid hit, exits to the seven-object scene,
and reopens through the inspector's Edit Voxel button. Boundary checks cover
Inside/Outside/None wall targeting, inside placement without growth, outside
growth, None blocking boundary hits, Walls first ray-priority swapping, mode
undo and save/load persistence; the boundary controls screenshot is
`out/voxel-edit-check/boundary-mode.png`. It then checks the
right-click object menu (Edit Voxel on an empty voxel with Edit mouse mode
active, Duplicate and Delete for voxel and non-voxel rows, one-step undo,
Escape close), fills the blank volume solid (512 cells), all walls (296), one
chosen +Y wall (64 at y=7) and two chosen walls (120 union cells), and records
the bounded 16³ large-volume edit metrics (4,097 cells; fill 6.9 ms, brush
down 2 ms, up 0.8 ms). It then reloads the slice scene, right-clicks a railing
object in the world view and asserts the same object actions plus world-only
Add object, hovers Add object and checks the submenu matches the sidebar
dropdown exactly (groups, options, order, viewport clamping and side placement),
clicks Blank and Plane through the submenu, and right-clicks empty world space
to get Add object only. Finally it fills a 96×96×8 chunk probe (73,728 cells),
asserts retained single-draw operation across 9 chunks, paints one cell and
asserts only 1 chunk rebuilds (`metrics.chunkedEdit`). Full mesh rebuilds for
mixed shapes remain O(cells + exposed faces).

## Testing protocol

Probes first, corpus second, artwork last. A tiny file that isolates one
construct is worth more than a full illustration, because the measured number is
interpretable.

- `corpus/probe/` — clip with transform, clip via style, clip-rule evenodd,
  `clipPathUnits`, user-space gradients with `rotate`/`translate`,
  `s1-stroke-closed-edge` (closed-subpath stroke ring), `i1-image-embedded`
  (data-URI raster, premultiplied sampling, both aspect-fit modes),
  `x1-extrude-asymmetric` (a right triangle that is not symmetric under
  x -> -x, so a mirrored end face cannot hide), `x2-extrude-two-tone` (red rim,
  green centre: the band samples the rim, so a second green blob is the far end
  face painted over the side wall), and
  `raster-fixture.png` (original-bytes asset used by `project-check`).
- `corpus/gradients/` — linear/radial/focal/reflect/href-chain/gradientTransform.
- `corpus/pattern/` — clip on the parent group over a blurred shape, clip on the
  shape itself, and `p3-href-transform` (stock-pattern href, rotated
  `patternTransform`, tile inside a scaled group).
- `corpus/parts/` — nested groups and labelled elements, one document whose
  parts are moved independently (`tools/parts.mjs --check` uses it).
- `out/test-images/` — PNG, JPEG and WebP fixtures for the drop/import tests.
- Alignment probes use three copies of a known-size logo at different X/Y/Z
  offsets; verify X/Y/Z align, centres/spacing distribution, overlap packing and
  undo. Group mode is checked with Relative to: Last selected: every moving
  plane gets the same delta, the pairwise spacing is unchanged, and the camera
  anchor stays fixed. Preserve-group positioning is checked with a two-object
  group plus an ungrouped object: the group keeps its internal spacing while
  the object aligns independently, and a group anchor flush leaves the camera
  fixed. `tools/shot.mjs` exposes `--select-many`,
  `--object-position`, `--object-align`, `--object-anchor`,
  `--object-distribute`, `--object-rearrange` and `--object-overlap`.
- Nested-group checks: `tools/pick-check.mjs` groups all three planes, then
  groups two of them again to create a child group; asserts `parentId`, the
  14 px-per-level indentation, the 24 px label-following disclosure and its
  rotation transition, the child block's open/closed height transition,
  right-edge item counts, parent visibility hiding descendants, child
  visibility leaving the parent sibling visible, inline renaming of both groups
  and objects with an input matched to the row size, and `parentId` surviving
  scene JSON. Drag/drop checks move a multi-object selection into a nested
  group, lift a group to the root, nest it again, and prove a group cannot be
  dropped into its own descendant. Insertion checks hover the upper half of a
  row and assert the curved bracket exists, then drop and assert the sibling
  order changed; hovering the lower half of a group header asserts the bracket
  is indented one level deeper.
- Sidebar checks: `tools/pick-check.mjs` measures the aside at 292 px, clicks
  the toggle, sees width shrink part-way through the 240 ms transition, then
  asserts width 0, content opacity 0, toggle at left 8 px with a rotated
  chevron, canvas width expanded by the reclaimed space, and the same values
  after reopening. A mid-transition sample asserts the canvas backing store is
  unchanged and sample pixels are still lit, covering the black-flash bug.
- Scene-list selection checks: `tools/pick-check.mjs` checks the group row's
  empty middle spacer uses a pointer cursor, clicks it and asserts the group
  children become selected; it clicks
  the camera row,
  Shift-clicks an ungrouped object and asserts the whole range is selected;
  repeats through a group block; and Shift-clicks Camera from an object anchor
  to prove the camera rejoins the selection with the intervening group children
  retained.
- Export checks: PNG alpha at a corner, JPEG MIME/extension, WebP MIME,
  arbitrary odd sizes, both camera sources, and 4K dimensions. `export-file`
  writes the decoded data URL so the result can be inspected directly.
- Camera checks (`node tools/camera-check.mjs`, 197 assertions): the camera
  settings popover follows the active Orbit/Camera view while the inspector FOV
  field edits the scene camera; opening the popover hides the duplicate
  inspector rows; 5 and 170 are representable; a FOV change repaints the
  viewport artwork (not just the selection overlay);
  camera-view wheel dollies without changing FOV, grows the artwork and records
  one undo step; dragging in camera view orbits the scene camera, Shift-drag
  pans it without rotating it, and Shift-wheel moves it forward without changing
  FOV; in Orbit view Shift-wheel moves the target while leaving zoom alone;
  fisheye switches hide FOV and show strength; margin 0/20 fit all AABB
  corners with the limiting axis on the margin and the bounds centred; blank
  distance leaves the Fit matrix alone; explicit distance is honoured; 16:9
  camera resolution drives the aspect when Crop is off; Crop on trims the short
  axis so camera and selection aspects agree and both margins are used; a pinned
  Camera card's Fit button and Crop/Aim toggles enable from the current object
  selection after the camera row is deselected and update the camera; both the
  pinned and active Lens selectors change `camera.lens`, and a toolbar lens
  switch changes the lens without moving or rotating the scene camera; orthographic
  and fisheye fit their own field; fisheye Aim preserves strength and baseline
  and frames by distance;
  Frame camera sizes a fisheye scene; the real logo-plus-cube scene exports
  inside its margin and its alpha bounds agree with the AABB projection;
  Camera can be multi-selected, counted, aligned as a centre or fixed anchor,
  and distributed with objects, with one undo restoring both camera and
  artwork.
- Gizmo-end checks: for all six orbit balls the resulting eye direction must
  match the clicked sign; camera-view X/Y do the same, and the end-on Z ball is
  clicked from both sides. A near-end-on pair is clicked inside the visible top
  circle but nearer the hidden centre, proving the top ball wins over centre
  distance; the paint order is also asserted farthest-first. The FPS badge is
  centred over the 120px gizmo by `right: 72px` plus `translateX(50%)`, so its
  width can change without drifting.

- Axis-guide checks: sweep yaw/pitch and assert `axisDebug` has three entries
  with finite lengths or a deliberate collapsed marker; no multi-million
  coordinate. Pan the target and confirm all three `axisDebug.mid` points move
  together to the projected world origin instead of staying at the viewport
  centre. At far zoom, confirm the lengths stay bounded and both ends fade
  rather than reaching the viewport edge at full opacity. Pan far from the
  world origin and confirm the axes and lattice stay at fixed world positions
  while the grid still fills the view. Confirm `gridDebug.fadeCenter` equals
  `[eye[0], 0, eye[2]]` and not the origin. Orbit through several yaws and
  confirm the fade stays centred under the camera while moving across stationary
  lattice lines. Check pitch 55 separately: the floor lattice must still be
  visible there, not just the axes.
- Face-camera checks: X/Y/Z are independent; All/None; Active view differs from
  Camera mode when the orbit view and scene camera have different rotations;
  toggling off restores the authored matrix; selection outline and exported
  pixels agree with the displayed orientation. Move the camera *after*
  enabling: Y must keep changing through yaw 0/90/180, X must clamp at ±90
  rather than flip, and Z must stay upright behind the object. Moving the
  tracking camera's position must also change `displayMatrix`, including in
  Camera mode while the viewport is in orbit mode.
- Extrusion checks: `node tools/extrude-check.mjs` loads the star, extrudes it
  with the API and by dragging the shape itself, and asserts a ten-point exact
  contour, ten edge-coloured side faces plus two end faces, the source document
  on both ends, depth bounds, one-step undo, cube front/top face resizing, and a
  scene.json save/reload round-trip. It also loads the Inkscape-authored
  DeepSand logo and asserts that its outer vector contour is used (132 points,
  full 178.468 bounds) rather than a cropped alpha mask, and that its side
  colours support both Exact and Smooth modes, with `sideColorMode` serialized;
  Smooth is judged by rendered pixels, because the mode flag alone passed while
  the side entry had dropped its vertex colours. An asymmetric probe compares
  the flat and extruded head-on silhouettes by mask IoU (0.96 the right way up,
  0.33 when the end face is mirrored) for both depth signs, so the visible face
  cannot drift out of alignment with its own side wall again. A two-tone probe
  (red rim, green centre) is extruded under a fisheye: down the axis exactly one
  green blob may appear (the near cap), and from the side none, because both
  caps are back-facing there. The old band slot produced two from the side; the
  side band samples the rim, so green on a wall can only be an end face painted
  over it. The logo's 132 side samples must all be blue-dominant, because its
  dark rounded-square bevel is edge treatment and not the fill; a fixed 8 px
  sample painted two black corner quads. A rounded-corner side drag must change
  exactly one local axis and leave the local axes orthogonal (|cos| < 0.005),
  which the old world-space rank-1 scale failed at −0.024. On the Tiger artwork
  no side sample may be vivid blue; a blue sample would mean the sampler left
  the orange/black wall and found an interior feature. Smooth is judged on the
  striped Tiger wall: Switching from Exact to Smooth must repaint over 1000
  pixels and the emitted blend must have graded quads with reduced raw/smooth
  difference, which is the difference between a blend and one antialiased seam
  per boundary.
  Solid is the default and is driven through the real row and picker: three
  buttons, the picker appears with the artwork's dominant chromatic colour, a
  picked colour fills every wall (orange pixel count above 2000), one mode step
  plus one colour step land in history, `scene.json` keeps
  `sideColorMode: "solid"` and `sideSolidColor`, and choosing Exact restores the
  sampled colours.
  It then loads the organic Tiger artwork and requires one closed silhouette
  with no cross-shape chord edges (longest edge under 80% of the contour
  diagonal), so a broken tracer cannot turn into fan walls.
  A drag through the fixed face is checked
  to produce negative depth. The star's side bands are dragged to prove they
  stay pickable and scale the solid; a plane side drag asserts the opposite
  bound stays fixed; an edge-on rotation asserts the side-only entry still
  renders; an empty-space drag asserts Extrude falls back to orbit; front and
  back main faces are asserted to be separately pickable, with a back-face drag
  holding the front fixed; and the logo side quads must stay under 15 draws
  because they are one side entry. Finally it boots one page per renderer
  preference, extrudes the star with contrasting orange walls, and asserts the
  WebGL2 frame is retained at quality 1 with two draws, that a camera drag keeps
  quality 1, and that the WebGL2 and CPU canvases agree at rest (SSIM 0.9936,
  MAE 0.19, 0.23 % over 48). The comparison draws `#view`, `#gl-view` and
  `#overlay-view` inside the render frame; a headless page screenshot can return
  a blank desynchronized `#view` after a renderer switch.
- Minecraft voxel rules checks: `node tools/voxel-minecraft-check.mjs` (38
  assertions) covers default-on rule normalisation, water flow levels/fall/
  drain, lava three-cell spread, infinite water source creation and toggle,
  grass-to-dirt with opaque covers and transparent exclusions, water's fixed
  `#3f76e4` tint, continuous sloped water corners and absent interior panes,
  fluid cell schema round-trip, fence/wall/gate neighbour geometry and live
  face counts, blue water / composite campfire picker icons, the rendered
  blue water pixel, studio Rules popover and rule persistence/undo,
  animation Pause/Play/Stop and animations-rule gating, campfire/portal/water/
  lava frame repaint, Editor/Rendered controls with Rendered outline
  suppression and an actual studio pointer edit running flow + grass rules.
- Voxel block/texture-pack checks: `node tools/voxel-blocks-check.mjs` (79
  assertions) covers Java/Bedrock pack parsing, block IDs vs arbitrary colour
  palette values, per-face tiles, grayscale-only biome tints (including muted
  model faces that stay untinted when the model's tintindex is authoritative)
  and Minecraft face UV orientation, grouped full-cube grass face culling,
  chunked full-cube overlay packing and browser grass-chunk parity, the bundled Invictus manifest/license/texture files, the full
  block library scroll/non-overlap layout, Voxel Studio search and selection,
  textured WebGL2/CPU parity, real file-input upload of a Java pack zip,
  voxel-packs/project-file persistence and snapshot reload restoring the pack,
  block definitions and textures. It also compiles representative complex
  models and block-entity synthetics (rails, beds, bells, stairs, fences, doors,
  chests, signs, banners, campfires, pots, conduit, heads, anvils), checks
  full-cube-model outline geometry, coplanar seam and fire-quad outline
  suppression, animated campfire frame playback and repaint, texture-only
  overlay-pack recompilation of already-used blocks, and water tint, verifies
  opaque-face retention and per-block transparent grouping in the mesher, and
  renders a 12x3x12 live gallery of blocks, glass, water and a stone wall
  behind them with same-frame canvas-composited CPU/WebGL2 parity (MAE 3.50,
  2.56 % >48 on content pixels, Rendered style without editor grid/outlines).

- Embedded-raster SVG checks: `node tools/svg-image-check.mjs` uploads
  `corpus/user/1796935015205-bluemountain.svg` into the scene editor and loads
  it in the 2D viewer. The file is a `baseProfile="tiny"` wrapper whose visible
  artwork is one `data:image/png` `<image>`; both pipelines must produce an
  image node with pixels and must not report `image` as unsupported.

- Picking/group checks: `node tools/pick-check.mjs` clicks real pixels to select
  the opt-in `?water=1` water cube, click through the logo's transparent rounded corner to
  the plane behind, verify click-through off selects the front rectangle, check
  nearest-plane and renderPriority order, group two objects and hide/show the
  group and one child, reload the serialized group/visibility state, rename the
  scene in the input and assert `scene.json` and `Harbour-Study-camera-320x240.png`.
  It also checks the mouse-mode strip's 32 x 32 icons, 6 px gaps, 12 px sidebar
  distance, default Select mode, the Extrude label, placeholder selection and
  the sliding highlight's mid-transition position.

- Voxel Studio checks: `node tools/voxel-edit-check.mjs` (315 assertions) covers
  voxel outline modes (Off / Plane edges / Color-ID regions / Every block) on a 4x4x4 cube,
  greedy flat-plane masks, CPU and WebGL2 screenshots, editor-only visibility,
  preference persistence,
  block shape geometry (cubes, bottom/top slabs, all 16 slope direction/height
  combinations), mixed-shape face culling, partial-shape raycasts and slab
  collision height, auto-grow world-position compensation and Trim, brushes and
  stroke interpolation, bounds sphere/cylinder helpers, box/sphere/cylinder/line
  shapes, wand/box/multi-region selection, clipboard
  copy/rotate/flip/paste/stack, palette add/recolour, face overrides, history
  digest and migration round-trip; browser: Edit-tool entry isolation,
  retained WebGL2, slab/slope placement, drag undo, paint undo, Automatic
  continuous hold, Only-while-moving and Single-per-click placement, exactly one
  block on a click with jitter filtering, unthrottled multi-face movement even
  at 5% speed, quadratic speed scaling plus self-hit timer hold/drag/double-back checks, disabled Speed UI outside
  Automatic, infinite-wall inside/outside strokes and toggle persistence,
  speed slider/input and brush/paint size numeric inputs, drag shapes in corner
  and center origins with live ghost
  previews, removal of the redundant Sculpt tab, mirror, face paint,
  Shift-add/Alt-subtract multi-selection, sphere brush raise/erase, eyedropper,
  wand, stack, Smooth brush mode (select wiring, HUD, footprint preview,
  cliff ramping, distant columns preserved, one-step undo), bounds popover
  manual resize/minimum/auto-grow and per-axis
  fixed-side anchors, fixed-size clipping, bounds undo/redo, studio-owned
  Home/double-click framing and blocked G shortcut, and right-drag
  orbit, Done restoration, final 6-object scene, the redesigned Add dropdown
  and blank-voxel flow, inspector and context-menu Edit Voxel re-entry,
  Duplicate/Delete/Rename/visibility across voxel and non-voxel rows,
  Escape closing the menu, selection fill solid/all-walls/chosen-walls counts,
  bounded 16³ edit timing, world-view right-click picking, the hover-expanded
  Add object submenu matching the sidebar options and running Blank/Plane,
  empty-world Add object-only menu, camera row and world-icon right-click
  menus with Duplicate/undo, empty pixels inside an empty voxel bounding box
  offering Add object only, chunk signature/edit metadata, 96×96×8 chunked
  single-draw rendering and dirty-chunk rebuild counts, boundary
  Inside/Outside/None + Walls first ray priority, growth rules, undo and
  scene.json restoration, and screenshots `out/voxel-edit-check/studio.png`,
  `blank-studio.png` and `boundary-mode.png`.

- File viewer and project-script checks: `node tools/files-script-check.mjs`
  (50 assertions) opens Project > Files on the slice demo, verifies SVG image
  preview, highlighted source toggle, Import file left of New script, context
  menu actions, inline rename of the entry script, imported text/PNG/script
  files, asset rename manifest updates, collision/referenced-delete guards,
  Duplicate and confirmed Delete, highlighted JS editing, filtering, relative
  `./math.js` imports, editor Play movement/visibility, Stop restoration, OPFS
  save/reopen, scene.json preview, imported-file persistence, ZIP round-trip,
  and the Lili export running the identical script; screenshots are
  `out/files-script-check/files-viewer.png`, `files-script.png`,
  `files-context.png` and `files-rename.png`.

- Homepage checks: `node tools/home-check.mjs` (32 assertions) verifies that
  `tools/build-pages.mjs` copies the root `index.html`, all four preview WebPs
  and the `ai-disclosure` page, keeps the `/play` and `/demo` redirects, and
  that `tools/serve.mjs` serves the homepage at `/`, redirects `/app`, and
  serves `/ai-disclosure/`. It drives the four preview tabs and keyboard arrow
  switching, checks the tool/footer links and the three required highlights,
  loads the 1440x900 image, asserts no horizontal overflow and that GitHub
  remains visible at 390 px,
  clicks the footer AI Disclosure link, checks the Setpiece-specific credits,
  cards, callout and shared navigation, and records `out/home-check/home.png`,
  `home-mobile.png`, `ai-disclosure.png` and `ai-disclosure-mobile.png`.

- Project checks: `node tools/project-check.mjs` serializes the live scene,
  saves/reopens it through OPFS, exports/imports a bundle, loads the same
  `scene.json` over HTTP, exercises the FSA wrapper with a directory handle,
  checks the OPFS and IndexedDB fallbacks, switches the menu between Static and
  Folder and reloads to prove the choice persists, drives folder Save As through
  the menu with a directory handle, checks the locked Folder half and hover
  tooltip on both an insecure origin and a secure Firefox-like page, asserts
  reload auto-restores the last project, waits for autosave to write a later
  transform and reopens it, checks the embedded-view new-tab hint, asserts a
  missing asset leaves the open scene intact, and asserts a graph edit marks the
  project dirty while selecting an object does not. A raster fixture in
  `corpus/probe/` proves original image bytes survive the round-trip.

- Depth / priority checks: `node tools/depth-check.mjs` asserts every slice
  demo priority is 0, then renders the player in front of, behind and underneath
  the railing/floor in both CPU and retained WebGL2. It checks leg/railing pixel
  counts (front legs visible, behind legs occluded by the voxel railing, below
  floor sees only the floor), that WebGL2 stays retained with no fallback,
  that the **Outlines through geometry** setting toggles, and that a Jump head
  raised -40 units outside the SVG viewBox still renders whole (1338 skin
  pixels).

- Input / locked-camera checks: `node tools/input-check.mjs` (52 assertions)
  covers schema defaults and custom bindings, keyboard diagonal normalization,
  world/camera/character movement frames, rotated basis signs, the vendored
  Lux-Pad 0.2.0 adapter against a synthetic standard Xbox gamepad (deadzone,
  left stick y inversion, A/RB actions, profiles), locked camera rig toggle and
  transition (logical immediate, visual +20.87° at 0.1 s settling to +90°),
  camera-relative right/forward/back movement, toggle-back, determinism and
  runtime snapshots, editor Controls bindings/undo, camera inspector locked
  fields, editor Play synthetic stick/turn/stop, and the slice demo E toggle
  and movement. Screenshot: `out/input-check/demo-locked-camera.png`.
- Timing / timeline easing checks: `node tools/easing-check.mjs` (29 assertions)
  covers legacy curve bit-identity, 35+ presets, cubic-bezier reference
  0.775561, steps start/end, schema round-trip, object/camera/state-machine
  sampling, timeline preset/custom bezier/steps editing and undo, segment
  easing glyphs and stacked duplicate-time keys. Screenshot:
  `out/easing-check/timeline-easing.png`.
- Reveal camera shot checks: `node tools/camera-shot-check.mjs` (35 assertions)
  covers schema fallbacks, enter/play/exit controller, live default return,
  interruption/stop, trigger + API execution, input lock, deterministic
  snapshots, inspector authoring/preview/undo, scene.json and Play trigger flows.
  Lili check also compares export reveal-shot camera pose with editor Play and
  confirms shot phase parity. Screenshot: `out/camera-shot-check/play-reveal.png`.
- Timeline event checks: `node tools/timeline-event-check.mjs` (29 assertions)
  covers normalization, point/interval/end/loop-wrap crossing order,
  once-per-loop fixed-step firing, camera clip restart sessions, runtime event
  actions (emit, animation parameter, camera shot), deterministic snapshots,
  event lane stacking with instant connector, drag snap, side-panel editing,
  add/delete/undo and scene.json round-trip. Lili check verifies a walk-clip
  event fires in both editor Play and the exported game. Screenshot:
  `out/timeline-event-check/timeline-events.png`.

- Attachment and follow-camera checks: `node tools/attachment-check.mjs` (59
  assertions) covers schema migration/normalization, rigid parent*local
  composition, topological chains, cycle skipping, lookAt orientation,
  parent-local round-trip, position vs rotation lag residuals and determinism;
  runtime heading, attached object rendering, attached camera framing/lag,
  snapshot determinism and `setAttachments`; editor inspector attach/offset/lag,
  parent movement, cycle rejection, detach keep-world + undo, modal G on an
  attached child, camera frustum following, editor Play, and `?demo=slice&play=1`
  third-person start/turn/settle with screenshots in `out/attachment-check/`.
  The Lili check now includes the attached third-person camera and asserts
  editor Play and exported camera matrices agree (<1e-3) and rendered frames
  match (SSIM 0.9991, MAE 0.1281).

- Camera/multi-camera checks: `node tools/camera-animation-check.mjs` (95
  assertions) pins schema camera migration/active mirror, camera animation
  normalization and sampling, runtime trigger actions (`setCamera`,
  `playCameraAnimation`, `stopCameraAnimation`), public game API routing, the
  editor camera list (+ Add camera, active badge, rename, delete/undo),
  scene.json round-trip, camera animation authoring/preview/Capture key,
  non-destructive preview, Orbit camera selection without view change,
  double-click camera view entry, Orbit preview frustum + authored ghost
  (`cameraDebug`), Timeline camera mode + Add key auto-create, camera/plane
  G/R/S keyframe transforms and inspector key edits (authored matrices
  unchanged), deterministic one-shot playback, Play camera switching and
  animation with authored data untouched, Stop restoration, and the Lili
  renderer plugin camera contract. Screenshots and report go to
  `out/camera-animation-check/`.

- Resolution checks: `node tools/resolution-check.mjs` runs a DPR-2 scene,
  verifies the backing canvas and auto material texture size, exports above the
  viewport size, re-bakes a clip probe at the projected export size, checks the
  2D viewer's document-area raster ceiling and the part editor's DPR canvas.
  The export path may be slow on the CPU backend by design; the check uses
  2560/1920 outputs to stay bounded.

- WebGPU raster checks: `node tools/gpu-raster-check.mjs` runs seven solid-fill
  probes (rect at 1x and 8x8 sampling, circle, even-odd donut, transformed
  multi-shape, skewed curve, closed-subpath stroke) through the GPU bake and the
  CPU reference at the same resolution. Node preflight asserts every probe
  produced fills, bands and segments; the browser then compares SSIM, MAE,
  % > 48 and alpha error. Current worst: donut SSIM 0.9971, MAE 0.0834, and all
  error is edge coverage. GPU bake time is reported beside CPU time.

- World/graph checks: `node tools/world-check.mjs` (131 assertions) pins HDR
  flat/RLE parsing, OpenEXR NONE/RLE/ZIPS/ZIP decoding and PIZ rejection, SH
  normalisation, world schema defaults/round-trip, separate HDRI lighting
  intensity/background opacity (0% hidden sky still lighting, 50% blend, 200%
  brightness, percent UI fields), EXR upload through the World panel,
  generalized Material output/offset, Surface Wave composite expansion,
  Environment-node HDRI sampling, directional/point/spot/HDRI/emitter shading,
  Editor-vs-Rendered HDRI visibility (0 px in Editor, 98.9 % background in
  Rendered), light direction response, unlit restore (0 px), automatic HDRI vs
  node-controlled HDRI, CPU/retained lighting parity, continuous-render FPS
  (60/60/60), Rendered viewport export with the sky, HDRI project asset
  round-trip, composite edit/group/new/snapshot flows, object-emitter lighting,
  and runtime lit-vs-unlit frames. It writes `out/world-check/report.json` and
  screenshots.

- Hardware performance: `node tools/gpu-parity.mjs --hardware` runs the same
  parity scenes through a hardware-first browser. It reports the WebGL renderer
  and WebGPU adapter and exits with a clear message when the host exposes only
  software rendering. The default run remains SwiftShader/CI.

- WebGPU runtime parity: `node tools/gpu-parity.mjs` runs the flat scene (GPU
  vector path) and the logo scene (CPU fallback) through WebGL2 and WebGPU at a
  fixed camera and 1280x800, compares screenshots (flat SSIM 0.99967 / MAE
  0.0173; logo 0.99955 / 0.0155), asserts one shared texture and three draws,
  and asserts a camera drag does not re-bake or change the draw count. It also
  records bake, frame and FPS for both, and requests `?renderer=webgpu` on the
  insecure `viewer.local` origin to prove the backend falls back to `webgl2`
  with a reported reason. The two backends run in separate browser processes
  because the SwiftShader Vulkan canvas path does not expose WebGL2.

- Scene-editor renderer checks: `node tools/renderer-check.mjs` loads the scene
  editor on localhost, replaces the demo scene with `corpus/gpu/flat-multi.svg`,
  drives the real `#renderer-mode` and `#render-style-mode` selects through
  WebGPU, WebGL2, CPU and Auto, and asserts the GPU bake, WebGPU/WebGL2 parity
  (SSIM 0.9952, MAE 0.230), CPU/WebGL2 parity (SSIM 0.99997), GPU picking (a hit
  selects the object, an empty pixel clears), Auto's CPU/WebGL2/WebGPU scores and
  live FPS, that a camera drag keeps rendering while the pointer is held still
  (full quality when fast, adaptive down toward 0.2 only on a slow host), and
  that every HTML GUI layer sits above the world canvases (max canvas z2 vs
  drop-overlay/axis-gizmo/workbench/zoom/FPS/badge/modal-hud/inspector/settings/
  voxel-studio/toolbar/mouse-modes), that `.world-layers` isolates and clips the
  canvases, and that the boot-error banner stays hidden. The stacked canvases
  are also what the existing camera/pick checks read in headless mode.

- Retained-vector performance: `node tools/vector-perf-check.mjs` builds a
  16-object vector grid, drags it on WebGPU and WebGL2, and reports draw calls,
  drag quality and FPS. The WebGPU path must keep quality 1 (no drag blur) and
  one draw per object. Use `--hardware` on a real GPU; without it the harness
  runs the deterministic SwiftShader WebGPU path.

- Editor startup/drag performance: `node tools/editor-perf-check.mjs` loads the
  scene editor at DPR 2 with Auto preferences, asserts the page is usable and
  the Auto benchmark is still deferred at first paint, then waits for the
  background Auto result. It replaces the demo with a flat artwork and drags:
  the backing store must halve to DPR 1, keep rendering while the pointer is
  held still, and restore DPR 2 with a full-quality release frame. It also
  enables/disables Continuous rendering in CPU mode and asserts the frame
  counter runs then stops. It records `out/editor-perf/report.json` and
  `drag.png`.

- Live-water drag check: `node tools/water-drag-check.mjs` loads the default
  `?water=1` water cube, waits for the displaced top surface, drags the orbit camera, and
  asserts a live top surface is still active (displaced mesh on a fast host,
  textured-quad fallback on a slow one), the water animation advanced, the mesh
  was not permanently disabled, quality did not collapse to the old 0.15
  preview, and the displaced mesh returns through the screen-space overlay after
  release with its height map intact. It records
  `out/water-drag/drag.png` and `report.json`.

- Animation path and Rendered overlay checks: `node tools/anim-check.mjs` builds
  a plane clip with keys at 0/0.5/1 s and verifies the persistent 49-point path
  and 3 nodes before selection, selects the 0.5 s graph key and asserts the
  node highlight (`selectedNodeTime === 0.5`), keeps the path with the Timeline
  closed in Editor mode, switches to Rendered mode and asserts grid, scene axes,
  page outlines, selection boxes, camera objects and collision volumes are
  hidden while the navigation gizmo stays and the Timeline-open path/nodes
  remain (box null), then
  closes the Timeline and asserts the clean Rendered overlay. It also tests a
  cube local-3D path and a camera path with a selected camera key. Screenshots:
  `out/anim-check/editor-path.png`, `rendered-path.png`, `rendered-clean.png`.

- Camera animation export checks: `node tools/video-check.mjs` adds a 1 s camera
  sweep clip to the scene, verifies the export Motion select lists
  `camera:<id>` and defaults to it in Camera mode with range end 1, exports a
  5-frame PNG sequence whose first/last MAE is 41.012 and whose frame 0 matches
  the authored camera still at MAE 0, asserts an object-clip export still
  reports `cameraClipId`, and exports/decodes the same clip as a 10-frame
  128x72 VP9 WebM (16,721 bytes, decoded 0 vs 0.8 s MAE 45.99, duration 1 s).

- `corpus/gpu/` — five solid-fill probes: overlapping rects, circles/arcs, an
  even-odd donut with a triangle, a transformed multi-shape with fill-opacity
  and a stroke, and a skewed curve. `runtime/demo/flat.json` uses
  `flat-multi.svg` for the end-to-end vector scene; `runtime/demo/scene.json`
  remains the CPU-fallback case.

- `corpus/3d/` — a plane with a user-space gradient ramp, a straight edge and a
  circle: the closed-form facts the 3D checks are built on;
  `extrude-star.svg` is a single ten-point path used by `tools/extrude-check.mjs`
  to prove exact vector contour reuse; `grid-plane.svg`
  is a straight-line grid used to make fisheye curvature and the 0% -> 100%
  transition visible; `clip-red.svg` and `clip-blue.svg` are two opaque
  crossing planes used by `tools/clip-check.mjs` to prove per-pixel clipping
  and `renderPriority`.
- `corpus/blend/` — synthetic `mix-blend-mode: luminosity`.
- `corpus/inkcape/` — 12 authentic Inkscape documents (tiger, stars, markers,
  filters, blend modes, mesh gradients, text-on-path, flowsample...).
- `corpus/user/` — real artwork; treat as an acceptance test.

Metric: SSIM, MAE, and `% pixels with max channel delta > 48`. Report all three;
SSIM alone hides structured error.

## Environment

- WebGPU needs a secure context: `navigator.gpu` is absent on
  `viewer.local`. `tools/gpu-*` serve the workspace from
  `http://localhost` and launch Chromium with `--enable-unsafe-webgpu`;
  canvas presentation through SwiftShader additionally needs
  `--enable-features=Vulkan --use-vulkan=swiftshader --use-angle=vulkan`.
  That path does not expose WebGL2, so `gpu-parity.mjs` uses one browser per
  backend. The adapter reports `architecture: swiftshader`. This is a CI
  fallback: the product and `--hardware` runs leave adapter choice to the
  browser. `readGpuInfo` reads `WEBGL_debug_renderer_info`, and the editor's
  `measure().renderer.webgl` / `gpu.adapterInfo` expose the chosen adapter.
- The reference build is chosen by `tools/inkscape.mjs`: the newest of
  `vendor/ink14/inkscape` and `inkscape` on PATH, and **never anything below
  1.4**. `/usr/bin/inkscape` here is 1.2.2; when it won by default the probe
  suite read 0.9756 instead of 0.9998, which reads exactly like a regression in
  our renderer. Below 1.4 the tools refuse to run rather than measure against
  the wrong ground truth. The chosen version is printed at startup and stored in
  `report.json`, so no report is anonymous about its reference. `INKSCAPE_BIN`
  still overrides everything, verbatim.
- The vendored build is Inkscape 1.4.2 from an extracted AppImage at
  `vendor/ink14`. Its bundle carries an older glibc, so `LD_LIBRARY_PATH` points
  at `vendor/ink14/shim` (only the genuinely missing libs), never the whole
  bundle — putting the bundled libc on the path breaks `/bin/sh`.
  `vendor/ink14/inkscape` wraps this.
- Chromium is available through the global `puppeteer` (`node_modules/puppeteer`
  is a symlink). `tools/shot.mjs` fulfills requests from disk against a synthetic
  origin because the sandbox proxy refuses plain HTTP to localhost.
- FSA and OPFS require a secure context (HTTPS or localhost). `viewer.local` is
  not secure, so screenshots can use it but project save/open cannot;
  `tools/project-check.mjs` therefore drives the editor from
  `http://localhost` with the same disk-backed request interception.
- Browser-safe modules must not touch `process` unguarded. `cpu.js` gates its
  trace flag on `typeof process !== 'undefined'`.
- `/tmp` is no-exec; keep executables and scripts under the workspace.

## Roadmap for the 3D goals

The engine is meant to end up as a 3D editor's renderer and as a runtime for
scenes shipped inside games. That shapes what comes next, in this order. This is
the renderer/correctness backlog; the product sequence for making games (the
rough Paper Mario playable slice, then the comfortable authoring suite) is the
"Game authoring roadmap" below, and it sets priority when the two overlap.

1. **Scene document.** `scene.json` plus manifest-referenced assets is in. The
   editor can save/open a project directory (FSA with an OPFS fallback), export
   and import a bundle, and load the same JSON over HTTP for the game. Remaining:
   move the serializer/deserializer out of the editor into a shared runtime
   module, support multiple named cameras, add revision/merge handling, and give
   the game runtime a material evaluator or pre-generated material textures.
2. **Depth.** The part tree uses per-plane painter ordering (`planeDepth` +
   stable sort at each layer level), which fixes parts behind other parts
   without breaking a flat artwork at an angle. The scene editor composites
   independent object rasters with a per-pixel ray/plane depth test, so
   intersecting objects clip at their real intersection line and
   `renderPriority` still overrides depth. Still missing: per-pixel depth
   *inside* one entry (a single document with parts at several depths), the
   displaced water mesh's true surface depth, and a shared rasterizer z channel
   that a GPU backend can use.
3. **3D clips, masks and filters.** Route clip geometry through the same
   projector (it is one more object-space path) instead of refusing it.
4. **Materials and shaders.** Paint kinds today are solid/gradient/pattern/image.
   A material is a WGSL module plus uniforms and samplers, resolved per part,
   with the CPU path keeping a deterministic fallback so tests still mean
   something.
5. **Camera as data.** `createCamera` takes a spec already; promote it to a scene
   object the editor can animate, and keep every lens in the project/ray pair
   contract so a new lens is not a new pipeline.
6. **WebGPU vectors and atlas.** The line-only compute path is in
   (`backends/webgpu/`): solid fills are flattened once, banded, rasterized by
   the ProGPU winding approach, and composited into one retained texture per
   asset. Remaining: analytic cubic winding, gradients/patterns/images/clips in
   the GPU path, a coverage/atlas cache keyed by (path, scale, orientation), a
   device-side paint composite, and a real-hardware measurement before the
   runtime default moves. The CPU reference is still the oracle: 1.9 s on the
   artwork and ~45 ms on a 357 px camera view, dominated by raster.

## Game authoring roadmap: playable slice → authoring suite

The renderer roadmap above is the technical backlog. This is the product sequence for
making Paper Mario-style games — 3D primitive map geometry, Inkscape-vector characters and
props, live animation and state machines — first playable, then comfortable to author.
Two milestones in order. Each phase names a checkable exit criterion; do not start a later
phase before the earlier one's checks are green unless a phase says it may run in parallel.

### Integration target: Lili's Game Engine

The exported game runs on [Lili's Game Engine](https://github.com/L1lith/Lilis-Game-Engine)
(`lilis-engine`, docs https://engine.webslc.com/). It is the operator's preferred game
engine and its conventions (docs plus its own `AGENTS.md`) are binding on the integration.
The engine was read directly (site and repo) before writing this section.

What the engine gives you:

- Plain ESM. Entities are Jabr Stores; EntityLists are Jabr Signals. Every dynamic actor is
  an entity; anything on an entity is fair game for plugins.
- Behaviour lives in plugins only: plain objects with `mount`, `unmount`, `tick`, `render`
  and optional `tickPriority`/`renderPriority`, passed to `createGameCore({ plugins })`.
  `createGameLoop()` is itself a plugin and calls `tick`/`render` in priority order.
- `createLevelLoader(entityList, levels, options)` mounts level objects with an
  `entityList`, `mount`, `load`, `tick` and `unmount`; level names can carry `@x,y` spawn
  coordinates. Plugins never import each other; they communicate through entity
  properties. Lifecycle must be symmetric and collision events queued, not mutated mid-step.
- **The core is dimension-agnostic.** The docs explicitly list `z` and `depth` alongside
  `x/y/width/height` as standard entity properties "for 3d games", and the plugin system is
  the supported way to add capabilities. Rendering and physics are optional plugins; the
  core has no rendering or physics dependency. A 3D renderer plugin and a 3D physics plugin
  are ordinary plugins on this contract.
- The **stock** plugins and utilities are 2D: Pixi ("high performance 2D renderer"), p5,
  Solid (DOM UI), Tiled maps, Matter ("2D physics simulator (non-deterministic)"), the
  camera and screen/world helpers, and the virtual coordinate space (origin-centre,
  typically −50..+50, y down, entity coords are centres; the docs say it can vary
  game-by-game). They are options, not the engine's coordinate law.

How Setpiece fits:

- **Setpiece authors and bakes; Lili hosts the game.** A shipped game is a Lili project that
  imports the Setpiece plugins, the generated level data and user game code. Custom code is
  ordinary Lili entities/plugins against a documented Setpiece game API; it never imports
  editor internals or the scene tree.
- **Integration lives in `integrations/lilis/`**, never in `engine/src/`. It owns:
  - `createSetpiecePlugin` — the 3D renderer plugin: owns its WebGL2 canvas/layer, loads the
    exported scene, bakes once, draws retained vectors/voxels/materials, and reads entity
    transform, visibility, animation and `renderPriority`.
  - `createSetpiecePhysicsPlugin` — the deterministic 3D physics plugin: fixed-step
    integration, collider shapes (`box | capsule | plane | voxel-grid`), static/kinematic
    bodies, triggers, gravity, character controller, queued collision/trigger events and
    guard against re-entrant entity writes (the pattern `matter.js` uses). It reads/writes
    entity properties (`x/y/z`, rotation, velocity, collider/rigidbody/trigger).
  - `createSetpieceLevel` — level objects (`entityList`, `mount`/`load`/`tick`/`unmount`) for
    `createLevelLoader`, mapping Setpiece actors, spawns and triggers to entities.
  - the coordinate convention module, the event/game API and the exported-project template.
  `engine/` and `runtime/` stay zero-dependency. The exported template declares
  `lilis-engine` (plus `matter-js` only when a project opts into 2D Matter physics) and
  pins the engine version.
- **Entity coordinates carry the 3D world.** Actors use Lili's documented
  `x/y/z` (+ `width/height/depth`, rotation/scale) in Setpiece world units; the Setpiece
  renderer and 3D physics plugins interpret them directly. A single
  `integrations/lilis/coordinates.js` converts only where a project mixes Lili's stock 2D
  utilities/plugins (virtual space, `@x,y` spawns, screen/world helpers) — never at call
  sites, and never as a forced mapping of Setpiece's world into −50..+50.
- **One simulation.** Editor Play and the exported Lili game run the same plugin stack and
  the same fixed-step simulation. No second physics, animation or state-machine runtime in
  `app/`. The step is deterministic (fixed dt, seeded RNG, explicit input, fixed
  accumulator, queued events) so gameplay, replay and the video exporter agree. Matter is
  documented by Lili as non-deterministic, so it is never the deterministic 3D core; the
  Setpiece 3D physics plugin is.
- **Physics stays swappable and independent of rendering.** Collision is data (`collider`,
  `rigidbody`, `trigger`) consumed by the Setpiece 3D physics plugin; a project that wants
  Matter's 2D rigid bodies can add Lili's Matter plugin alongside (for 2D gameplay/demos,
  not for deterministic export). Rendering never reads physics internals and physics never
  imports the renderer.
- **Public game API**, stable before export is considered finished: named scene object →
  entity handle; trigger enter/exit; animation events and state-machine transitions; set
  animation clip/state parameters, visibility and material overrides; move, spawn, despawn.
  Documented and covered by `tools/lilis-check.mjs`.
- **Integration cautions (verified against `lilis-engine` 1.1.6 / docs, fix in Lili or avoid
  in the adapter):** `createGameCore.getPlugins(filter)` references an undefined `type`, so
  filtering is ignored; `removePlugin` calls the plugins collection as a function; the level
  loader leaves a `console.log` on mount; `createMatterBoundaries` hardcodes the bottom wall
  at `50`; `src` imports `sandhands` and `tiny-emitter` directly although `package.json`
  only declares `jabr`/`yargs` (they resolve through npm's flat hoisting via Jabr — declare
  them or test under strict resolution); `lilis-engine` is licensed under ESMIT/MESMV, so
  an exported project bundling it must reproduce that license. Pin the engine version and
  keep the adapter's use of core APIs small so these can be fixed upstream without blocking
  Setpiece.

### Milestone A — rough Paper Mario playable slice

Goal: prove the whole pipeline end to end on one small level. Everything is the thinnest
version that exercises the real contract; polish belongs to Milestone B.

**A1. Shared contracts first.**
- Move the scene schema/serializer out of `scene3d.js` into `engine/src/scene-schema.js`;
  version the document and add migrations. New optional sections: `colliders`, `triggers`,
  `rig`, `animations`, `stateMachines`, `materials`, `voxel`, `play`. Derived data (parsed
  SVGs, bakes, meshes, runtime state) is never serialized.
- Split `scene3d.js` incrementally into store/commands, selection, transform tools,
  outliner, inspector, render loop, project bridge, graph bridge and play controller while
  touching each area; no big-bang refactor and every existing check stays green per step.
- Factor the runtime seam: `runtime/` exposes a fixed-step `createGame({ scene, input, ... })`
  with `step(dt)` / `render()`; `integrations/lilis/` wraps the same functions as Lili
  plugins (renderer, 3D physics, level) so the editor Play button and an exported Lili game
  share one simulation. Entity properties use Lili's documented 3D-friendly names
  (`x/y/z`, `width/height/depth`, rotation/scale).
- Exit: one document loads in editor and runtime; edit → save → reload → play agrees; all
  existing `tools/*` checks green.

**A2. Play in the editor.**
- Play / Pause / Stop over the viewport; viewport uses the scene camera (or the active
  named camera); keyboard input route; fixed 60 Hz accumulator with render interpolation and
  a simulation clock; stop restores the authored scene exactly (simulation never mutates the
  document).
- Exit: a box/plane map with a test actor is controllable in the editor; pause/stop restores
  the edit view; two runs with the same inputs match bit-for-bit.

**A3. Collision, gravity, triggers, loading zones.**
- Collider data: shapes `box | capsule | plane | voxel-grid`; static and kinematic; layers
  and tags; `trigger` volumes that detect without colliding. Editor create/select/resize
  with overlay visuals; invisible walls are colliders with no render; triggers show volume,
  label and actions.
- Character controller: grounded, walk, jump, minimal step/slope handling; the physical
  body (capsule/cylinder) is independent of billboard art.
- Loading zone = trigger with actions (`loadLevel`, `spawn`, `camera`, `emit`); generate
  Lili `createLevelLoader` level objects from Setpiece levels.
- Physics implementation: pure deterministic collision/controller in `engine/src/collision.js`
  (fixed step, seeded, no wall clock) plus `integrations/lilis/physics-3d.js`, which exposes
  it as `createSetpiecePhysicsPlugin` on the Lili plugin contract: reads/writes entity
  `x/y/z`, rotation, velocity and `collider`/`rigidbody`/`trigger` properties, queues
  collision/trigger events, guards re-entrant writes like `matter.js` does. Lili's stock
  Matter plugin is 2D and documented non-deterministic; it is not the 3D core.
- Exit: floor/wall/box collision, gravity, a blocking invisible wall, a non-blocking trigger
  that loads a second level, and a trigger that emits an event; the same step runs via the
  Setpiece runtime and the Lili 3D physics plugin.

**A4. Cut-out vector character, clips, minimal state machine.**
- Rig = the SVG part hierarchy already exposed by `parts.js` (local transforms and pivots);
  no new SVG parsing. Character visual = face-camera billboard planes; physics = capsule.
- Animation: clips of keyframed part/object transforms, opacity, visibility, colour/frame
  swap; sampler in `engine/src/animation.js`; minimal timeline (clip, key part transform,
  scrub, preview).
- State machine in `engine/src/state-machine.js`: states → clips/poses, transitions on
  bool/number/trigger parameters, optional blend; parameters fed by the controller (speed,
  grounded, input). Minimal state-list authoring UI for the slice.
- Exit: idle/walk/jump clips and transitions respond to movement; a trigger fires a state;
  clips and states survive `scene.json` and play identically in editor Play and the exported
  Lili game.

**A5. Minimal seamless map material.**
- One procedural/triplanar material on primitive map geometry, evaluated in world/surface
  units (tile size in world units, fixed physical scale when an object resizes). WebGL2
  runtime path with the CPU oracle sampling parity; minimal UI (tileable preset or tile
  image, tile size, rotation).
- Add only the UV plumbing needed: a `uv` attribute + layout descriptor on the mesh path,
  and arc-length/depth for the extrusion band with exact integer loop closure if a looping
  prop is needed in the slice.
- Exit: box/cylinder map geometry repeats seamlessly at two scales; CPU vs WebGL2 parity
  holds; rescaling the object keeps tile size fixed.

**A6. Minimal Lili export.**
- `integrations/lilis/`: `createSetpiecePlugin` (3D renderer plugin: owns its WebGL2
  canvas/layer, renders the exported scene through the retained path, applies entity
  `x/y/z`/rotation/visibility/animation/`renderPriority`), `createSetpiecePhysicsPlugin`
  (the deterministic 3D physics plugin from A3), `createSetpieceLevel` (level objects with
  entities for actors/triggers and static colliders for `createLevelLoader`), the coordinate
  convention module for mixed 2D Lili utilities, and the event API.
- Export writes a runnable Lili project: `scene.json`, `assets/`, the integration modules, a
  minimal `game.js` that composes `createGameLoop`, the Setpiece renderer plugin, the
  Setpiece 3D physics plugin and a user plugin, plus a README; pin the `lilis-engine`
  version. The project runs without the editor.
- `tools/lilis-check.mjs` boots the exported project headless, loads the level, steps
  inputs and asserts actor positions, trigger events and a rendered frame; it also asserts
  the editor Play frame and the Lili frame match at the same simulated time.
- Exit: the slice level runs in a Lili project with a small custom plugin reacting to the
  loading-zone trigger and reading/modifying entities through the documented API; 3D
  positions/transforms round-trip through entity `x/y/z` without loss.

**A7. Minimal deterministic video / PNG-sequence export.**
- Timeline-driven offline render at fixed dt, camera, resolution/DPR and seed; reuse the
  existing export compositor and omit editor overlays.
- Primary output: PNG sequence zipped with the vendored `fflate`. Video file through
  WebCodecs when available (`VideoEncoder`: WebM VP9/VP8 and MP4 H.264), otherwise
  documented external encode in `tools/` (`libvpx-vp9` for `.webm`, `libx264` for
  `.mp4`). Range, FPS and size live in the existing export dialog.
- Exit: a 3–5 s character-animation clip exports as a PNG zip and (where supported) video,
  with frames matching the viewport/Play frame at the same time.

**A8. Minimal voxel import.**
- `kind: 'voxel'` scene object: palette-indexed sparse volume plus optional per-face
  overrides. 2D import: PNG → alpha threshold → extruded volume (depth in voxels), front/back
  faces keep source pixels, sides get a default/edge-sampled palette colour.
- Face-culled mesh with palette colours into the existing mesh path; grid raycast picking;
  voxel-grid/AABB collision. The object is edited in the existing world view, never a
  separate page.
- Exit: a pixel railing imports as a voxel prop that renders, picks and collides; automatic
  side colours are acceptable. Paint/carve tools are Milestone B.

**A9. Shared input layer with Lux-Pad.**
- **Implemented:** vendored Lux-Pad 0.2.0 adapter, pure action/movement
  snapshot, left stick + keyboard bindings, locked camera 90° turn, editor
  Controls panel, profile save/reset, exported Lili input plugin and
  `tools/input-check.mjs`. Remaining: full action capture/rebinding UI and
  contexts, hardware remap wizard UI, right-stick camera look, touch/mouse.
- Original target: Add a deterministic input adapter shared by editor Play, the runtime and the Lili
  renderer: keyboard + [Lux-Pad](https://github.com/L1lith/Lux-Pad) (0.2.x)
  gamepad state sampled once per animation frame into a plain action snapshot
  (`moveX`, `moveZ`, `jump`, `interact`, `confirm`, `cancel`, `menu`, …) with
  frame-latched edge flags (`jumpPressed`, `interactPressed`, …). The pure
  simulation (`runtime/game.js`) only receives that snapshot and never touches
  `navigator` or `Gamepad` objects.
- Keep `engine/` and `runtime/` zero-dependency: Lux-Pad lives behind an
  injected input provider in `app/` and `integrations/lilis/` (or a vendored ESM
  bundle with MIT + SDL_GameControllerDB zlib notices). Prefer `lux-pad/core`
  or `lux-pad/custom` in shipped projects; the full 2,300-row SDL database is
  optional in an editor controller panel.
- Action layer: default action→canonical mappings, active-device switching,
  gamepad hotplug, haptics for impacts/action commands, and a controller setup
  panel using `createRemapSession`/`runRemapWizard`/`createProfileStore`.
  Profiles are user game settings (localStorage keyed by controller
  fingerprint), never scene project data. Full action rebinding (gamepad +
  keyboard, conflicts, contexts) sits above Lux-Pad's canonical hardware remap.
- Tests inject fake `navigator`/gamepad snapshots (`createLuxPad({ navigator,
  now, requestAnimationFrame })`) and assert identical fixed-step results in
  editor Play and the Lili export; a real controller is not required in CI.
- Exit: keyboard and gamepad drive the same actions; a recorded input sequence
  produces identical snapshots in Play and Lili; remap profiles persist and
  apply live; no per-frame input polling inside the simulation.

**A10. Multiple cameras, camera animation, and gameplay camera foundation.**
- **Multiple cameras:** `scene.cameras` is an authored array of camera records
  (`id`, `name`, `matrix`, `lens`, `fov`, `warp`, `resolution`, `orthoHeight`,
  `cropAspect`, `aimFit`) plus `activeCameraId`. `scene.camera` remains a
  normalized mirror of the active camera for v1/v2 readers and old checks.
  Editor: camera rows in the scene list, Add camera, select activates, rename,
  delete (never below one), active marker, undo/redo; API
  `cameras()/addCamera()/removeCamera()/setActiveCamera()/renameCamera()/updateCamera()`.
  Runtime, Play, exports and the Lili renderer resolve the active camera record
  rather than assuming one global camera.
- **Camera animations:** dedicated `cameraAnimations` section (versioned,
  normalized) with clips bound to a camera id: `duration`, `loop`, and
  keyframe tracks for `position` (world eye), `rotation` (Euler degrees),
  optional `target` (look-at point, overrides rotation), `fov`, `warp` and
  `orthoHeight`, reusing the existing easing/sample model. A shared pure
  evaluator (`engine/src/camera-animation.js`) samples a clip against a base
  camera without mutating authored data. Editor: camera inspector animation
  block (clip select, New/Delete, duration/loop, Capture key, Scan/scrub,
  Play/Pause, time readout) previews through a non-destructive camera override;
  camera editing exits preview so keys can be captured from the real camera.
- **Runtime/Play/Lili playback:** deterministic camera animation state advances
  on the fixed simulation clock; trigger actions add `setCamera`,
  `playCameraAnimation` and `stopCameraAnimation`; one-shot clips hold their
  last pose when finished until stopped or changed. Editor Play renders
  through the runtime active/animated camera without mutating authored camera
  records; Stop restores the authored view exactly. Exports use the active
  camera or the sampled clip pose. The Lili renderer plugin and game API expose
  the same camera actions.
- **Gameplay camera foundation:** generalized object/camera attachments
  (`attachments`), locked-direction camera rig + 90° turn action
  (`input`, `camera-rig.js`), camera-relative movement frames, and triggerable
  reveal camera shots with enter/play/exit glide (`cameraShots`,
  `camera-shot.js`) are in. Remaining camera work: look-ahead/dead zones,
  camera zones/volumes and blended transitions, occlusion/collision
  avoidance, triggerable shakes and cross-fades between camera clips.
- Exit: two cameras switch in editor Play and the exported Lili project with
  identical camera matrices; a keyed camera flythrough scrubs and plays back
  deterministically; an attached follow camera lags rotation while tracking
  position and keeps the player framed; authored camera data is untouched by
  Play; scene save/load and undo restore cameras, clips and attachments.

**Milestone A exit criterion (the acceptance test):** from a clean project, author a small
level with box/plane geometry and a seamless map material; place a rigged Inkscape character
with idle/walk/jump clips and a minimal state machine; give it gravity, floor/box collision,
an invisible wall and a loading-zone trigger that swaps levels; import one pixel-art voxel
prop that collides; press Play and control the character through the trigger; export a short
PNG sequence (and video where supported); export the same level as a Lili project and run it
with a small custom plugin that reacts to the trigger. Existing checks plus new play, anim,
material, voxel, lilis and video checks are green.

### Milestone B — comfortable game-authoring suite

Goal: turn the slice into an authoring environment for a real Paper Mario-style game. Every
phase extends Milestone A's contracts; no forked formats or second runtime.

**B1. Animation and rig authoring.**
- Timeline: multi-track keyframes, easing, loop/once, events, copy/paste, selection, scrub;
  per-object/character clip library; cross-fades; keyframe editing of part transforms and
  colours. Rig editor: pivots, hierarchy, attach points, part swaps. Path/mesh deformation
  bones remain a separate later track — cut-out rigging is the Paper Mario case.
- Exit: a 4+ clip character is authored without JSON; edit scrub and Play agree; animation
  events fire state-machine triggers.

**B2. State-machine authoring.**
- States, parameters, transitions, conditions, blend times, entry/exit events; validation
  (unreachable states, missing clips/parameters); Play debug overlay (current state,
  parameters, recent transitions). Graph UI via Rete or a lighter dedicated editor; runtime
  remains `engine/src/state-machine.js`.
- Custom-code API: set/read parameters, force states, subscribe to transitions.
- Exit: a character graph authored in the UI drives movement/jump/trigger reactions and
  runs identically in the exported Lili game.

**B3. Materials, UV and runtime shading.**
- Full material mapping descriptor: procedural 3D, triplanar, arc-length (extrusion band),
  cylindrical/spherical/plane/box with orientation; object/world/surface units; tile size,
  rotation, offset; exact/free loop and seam feather; mip chain and atlas; mirrored/stamped
  stochastic tiling for bitmap tiles.
- UV attribute on the mesh path; cylinder/sphere primitives with authored seams and pole
  handling; pure material-graph evaluation/GLSL moved from `app/graph/` to
  `engine/src/material/` so editor and runtime share it. WebGL2 is the runtime target; CPU
  oracle for parity; bake-to-texture fallback honoured.
- Material library/presets; per-material runtime overrides from custom code.
- Exit: map geometry (box/cylinder/sphere/extrusion/voxel faces) tiles seamlessly in every
  mode; exact closure around cylinders; parity and performance numbers recorded.

**B4. Voxel studio.**
- Initial Voxel Studio is in (`app/editor/voxel-studio.js`): isolated entry
  from the Edit tool, brushes, shapes, multi-selection/clipboard, palette,
  slabs/slopes, undo/redo, auto-grow. Remaining: full-screen paint/carve/slice
  workspace, greedy/chunked meshing and detailed voxel props.
- Full painting workspace as a full-screen mode of the existing app (same document, undo and
  project; not a new page): 2D slice editor, palette editor, per-face paint, carve, fill,
  mirror/symmetry, selection, copy/paste and undo/redo; conversion preview with depth and
  side-colour controls; sprite-sheet import.
- Mesh generation with greedy meshing and a palette atlas; chunked dirty-region rebuilds so
  editing stays interactive; voxel collision, picking and animated rigid props; round-trip
  through `scene.json`, the Lili export and collision.
- Exit: editing a detailed voxel prop stays interactive; every voxel command undoes in one
  step; the exported game collides with it.

**B5. Video and export suite.**
- Export options: range, FPS, resolution, camera source, background, transparent/solid;
  WebM/MP4 via WebCodecs when available, ffmpeg fallback in `tools/`; progress and cancel;
  frame-accurate comparison against Play; batch/sequence presets.
- Export a runnable Lili project bundle containing scene, assets, integration code and the
  user's `game.js` scaffold, with documentation for writing custom plugins against the API.
- Exit: a 30 s animated showcase exports and replays frame-identically; the exported project
  runs after `npm install` with only the documented dependencies.

**B6. Gameplay, physics and play-in-editor polish.**
- Character-controller refinement (steps, slopes, moving platforms if needed), kinematic
  colliders, gravity directions/zones, trigger actions (camera, spawn, events, animation),
  collision layers/masks, collider/trigger/state debug overlays.
- Lili integration: keep `createSetpiecePhysicsPlugin` as the deterministic 3D core; add
  optional Matter bodies only for projects that use 2D rigid bodies (Matter is documented
  non-deterministic, so not in deterministic export/replay); queued collision events mapped
  to entity events; multi-level loading, spawn points, named cameras; runtime save/restore
  of entities, state machines and scene overrides separate from authoring undo.
- Exit: a two-level demo with a moving platform, trigger and state-driven gameplay runs in
  both editor Play and Lili with identical fixed-step results.

**B7. Game essentials (not in the original feature list, needed for real games).**
- HUD/menus: HTML/Solid overlay through Lili's DOM layer for game UI; in-world text needs a
  real glyph-outline text path (renderer gap) — HTML HUD first, in-world text later.
- Audio: Lili's `music-player` plugin / WebAudio for music and SFX, authored as timeline and
  state events, assets in the manifest.
- Input: keyboard + gamepad mapping, rebinding, menu navigation, pause; runtime save/load of
  game state and checkpoints; packaging as a standalone Lili project (Vite/Solid or
  Vite-minimal template) with build scripts and dependencies.
- Exit: a small game with HUD, audio, rebindable input, two levels, save/load and a runnable
  export.

**B8. Organisation and hardening.**
- Finish the `scene3d.js` module split; fold overlapping legacy pages (`3d.html` part
  editor) into scene-editor modes once parity is proven; keep one schema and migrations.
- Add checks for every new subsystem: `play-check`, `anim-check`, `material-check`,
  `voxel-check`, `video-check`, `lilis-check`; fixed-step determinism (same seed/inputs →
  identical transforms, events and frame hashes), CPU/WebGL2 parity, Play-stop restoration,
  and a committed game-demo fixture in `corpus/` or `demos/`.
- Record new invariants in `AGENTS.md` as numbered items with measurements.
- Exit: a fresh contributor can build a level, animate a character, export and run it by
  following docs; CI runs all checks.

### Ordering rationale (do not reshuffle without a reason)

- **A1 first:** the scene schema is the contract every phase extends; incremental module
  splits avoid a later rewrite. Adding fields is cheap before projects exist.
- **A2/A3 before A4:** state machines and the controller need grounded/speed/trigger
  parameters and a fixed-step loop; Play mode is the fastest validation of the shared
  runtime and the Lili plugin seam.
- **A6 early, B5/B7 late:** establish the Lili export/plugin seam as soon as there is a
  slice to export, or the data model drifts from what Lili consumes; polish the scaffold and
  game essentials later.
- **A4 before A7:** video export samples clips, so it cannot be deterministic before the
  animation/time model exists; the still-image exporter already exists.
- **A5/B3 before B4:** voxel faces use the material/palette/UV sampling path; mesh, UV and
  texture plumbing is shared with primitives, so doing materials first avoids a voxel-only
  path that later has to be replaced.
- **B1/B2 before B5/B6:** clips, events and state transitions are what video and gameplay
  assertions test.
- **A8 in the slice, B4 after:** the minimal voxel import proves the data model without the
  UI-heavy paint/carve workspace. B4 is isolated enough to run as a parallel track once
  A1/A3 land, if two work streams exist.
- **A9/A10 alongside A2/A3:** gamepad/remapping and cameras are interaction foundations; the gameplay follow-camera and camera-relative movement build on the multi-camera and camera-animation contracts before authoring many levels.
- **Not now:** general mesh modelling/sculpting, a full UV unwrap/atlas editor (use xatlas
  only if importing external meshes), a general-purpose physics engine, WebGPU parity for
  new features (WebGL2 is the game-runtime target), and audio before B7.

### Testing protocol additions

- New probes must be deterministic: same seed, inputs and fixed steps → identical
  transforms, events and frame hashes; simulation never reads wall-clock time.
- Every new paint/backend path keeps the CPU oracle: material parity at rest and in motion;
  voxel mesh vs voxel data; the exported Lili project rendered headless and compared with the
  editor Play frame at the same simulated time.
- Stopping Play must restore authored state exactly (no document mutation), and authoring
  undo must never record a simulation step.

## Known gaps, in priority order

1. Filters beyond a single `feGaussianBlur` (26 primitives; `feTurbulence`,
   `feDisplacementMap`, lighting are the large ones). `filters.svg` is 0.7469
   and its whole error is here; the layer, clip and pattern machinery under it
   now agrees with Inkscape.
2. Blur fidelity: `color-interpolation-filters` defaults to linearRGB in SVG and
   Inkscape often overrides to sRGB; blurring in the wrong space reads as "dim".
   Box-pass radii also need checking at large sigma.
3. Text: not implemented. Planned as real glyph outlines (cmap, glyf/CFF, kern)
   rather than `fillText`, so output does not depend on the browser.
4. objectBoundingBox pattern units disagree with Inkscape 1.4.2. We place the
   content by the spec (a 0.1-wide rect in a 0.2 tile starts at the tile
   origin); Inkscape starts it half a tile in and renders the tile softly, as
   if it were a filtered low-resolution surface. Our reading is not obviously
   wrong, so check against a browser before changing anything — and do not
   change it to match Inkscape on the strength of one screenshot.
5. `preserveAspectRatio="... slice"` on `<image>`: Inkscape 1.4.2 appears to
   ignore the slice and fit inside the rect instead. We clip to the rect and
   scale to cover, which is what the spec says. Failed as a parity probe for
   that reason; the slice path is covered only by inspection.
6. The node-side 2D renderer still decodes only base64 `data:image/png` URIs
   (`tools/image.mjs`); JPEG/WebP and external hrefs report an `image`
   diagnostic there. The scene editor, part editor and 2D viewer now predecode
   embedded hrefs through `app/svg-images.js` (PNG/JPEG/WebP/GIF/SVG, data URLs
   and CORS HTTP) and pass the synchronous hook into `buildScene`. Relative
   image hrefs inside a project-folder SVG are not resolved yet; data URIs are.
   Browsers bound decoded embedded rasters at 8192 px on the long side and a
   24 MP budget.
7. Mesh gradients (`inkscape:meshgradient`).
8. WebGPU vector coverage handles solid fills only. Radial/linear gradients,
   patterns, embedded rasters, clips, masks, filters and non-normal/alpha
   layers fall back to the CPU bake for the whole asset. Curves are host-
   flattened at 0.12 rather than analytically wound on the GPU. There is no
   coverage cache or atlas yet, so every asset owns one texture and repeated
   placements share the bake but not a packed surface.
9. The WebGPU frame loop is slower than WebGL2 on this SwiftShader host
   (~33 FPS vs ~58 FPS on the 1280x800 flat scene) and its 1024 px vector bake
   is ~757 ms against ~47 ms on the CPU. That is why `?renderer=webgpu` is
   opt-in and the default remains WebGL2. Real-hardware timing is still needed
   before either number is generalised.
10. The WebGPU raster path (`copyExternalImageToTexture` for dropped bitmaps)
    is implemented but not yet covered by a parity probe; the current parity
    scene uses the SVG logo fallback. Add a dropped-PNG scene to
    `gpu-parity.mjs` before relying on it.
11. `circle43` paints far fewer pixels than its geometry implies; needs checking
   with a lowered attribution threshold first.
12. Export is capped at 8192 px per side and renders in one pass; a tiled
    implementation is only needed if scenes grow beyond that memory budget.
13. Scene objects now composite per pixel by their entry plane's ray distance,
    so intersecting objects clip correctly and priority still wins. A single
    entry is still one depth: a document whose own parts sit at different
    depths, or the displaced water mesh, uses one plane depth for all of its
    pixels. The part editor still uses its per-plane sort, because it compiles
    one scene tree rather than independent object rasters.
14. Direct world-axis scaling of a rotated object can introduce shear. The
    matrix is correct, but the numeric inspector decomposes TRS and therefore
    shows the closest rotation/scale.
15. The scene editor has no object duplication. Saving, loading and undo are in.
16. Fisheye strength spans rectilinear and full sphere. The lens has a fixed
    60 degree perspective baseline, `warp` 0 is that rectilinear view, and
    `warp` 1 is a 360 degree equidistant fisheye. Intermediate settings
    interpolate the rim angle and the radial curve. Do not expose a FOV control
    for this lens: it would fight the strength slider for the same endpoint.
17. Objects with clip/mask/filter effects still bake through the 2D pipeline,
    but the bake is now re-run from the object's projected size (view cap 2048,
    export cap 8192) instead of staying at 1280. Native 3D effect execution is
    still missing, as is a z-buffer for intersecting planes.
18. A 360 lens now uses the same per-pixel ray/plane depth as every other lens,
    so planes that wrap through the rim order by their actual ray distance.
    A rear plane directly behind the camera still compresses its details into
    the outer annulus, as the projection requires.
19. A plane whose extent contains the exact backward direction crosses the 360
    pole, where every azimuth maps to the rim. Such a fill can self-intersect
    or render empty; off-axis objects behind the camera render correctly. Pole
    seam handling is still missing.
20. Firefox and Safari cannot write to a user-chosen folder; they are locked to
    Static bundle mode. Folder auto-save is Chromium-only. A native Tauri shell
    is the route to filesystem access in those browsers.
21. The scene editor's WebGPU renderer supports flat SVG, raster and plane
    objects in Editor (and material-free Rendered) style. Cubes, material
    graphs, fisheye lenses and frames with intersecting non-parallel planes
    fall back to the existing per-pixel Canvas2D compositor; a single GPU frame
    cannot represent those cases. Clips/masks/filters inside an object still
    use the backend's CPU bake fallback.
22. Auto renderer timing is measured on the actual browser. On SwiftShader the
    scene editor's WebGPU frame is slower than WebGL2, so Auto chooses WebGL2 or
    CPU for flat scenes; the same comparison may reverse on hardware. Auto style
    skips measurement when no material/cube exists because the two styles are
    identical. Headless screenshot harnesses default to WebGL2/Editor unless a
    preference is stored.
23. CPU mode removes the WebGL2 water mesh and uses the flat CPU material
    raster in Rendered style; the material graph preview panel may still use its
    own WebGL2 canvas. It is a compatibility fallback, not a promise that every
    material effect is CPU-evaluated at full animation rate.
24. Extrusion is face-based, not a mesh. Side faces are one flat quad per
    simplified contour edge, sampled from the adjacent artwork colour and grouped
    into discrete colour runs; they do not receive material graphs. The band is
    one separate entry, not one full-canvas entry per edge. A silhouette side
    drag scales the whole solid about the opposite side's plane instead of
    adding a genuine new cross-section; the opposite side stays fixed but the
    face texture stretches. Depth is signed, so the active end can pass through
    the fixed end. Overlapping/composite artwork falls back to a filter-free
    high-resolution alpha union for the contour because a vector polygon union is
    not implemented; a single fill that contains all other fills is selected as
    an exact outer contour. WebGL2 renders extrusions on the retained path: each
    end cap is the same baked quad and the side band is one coloured mesh, while
    WebGPU still rejects every `faces` object and falls back to the legacy CPU
    compositor (item 131).
25. Voxel editing now has a Voxel Studio toolbox inside the scene editor
    (brushes with Automatic/Only-while-moving placement and 5–200% speed slider/input, drag-sized
    box/sphere/cylinder/line shapes with corner/center origins, multi-region
    selection/clipboard, paint/face paint/eyedropper, mirror, palette, slabs
    and slopes at 1/4..1, and persisted bounds size/minimum/anchors/auto-grow settings
    heights) with immutable volumes and auto-grow compensation. Object rows
    have a right-click Edit Voxel/Duplicate/Delete menu, and Studio Fill
    supports solid, all-wall and chosen-wall modes. Performance is now numeric
    occupancy/dense-grid meshing with per-volume caches and direct packed GPU
    uploads (60k dense cells ~10 ms; 30k sparse/180k faces ~73 ms; 4k-cell
    brush edits a few ms) plus greedy meshing and 32³ incremental chunks for
    large all-cube volumes (test level 60 FPS continuous; 1-of-9 chunk rebuild
    on a 73k-cell paint). Remaining limits: mixed-shape and auto-grow/paste
    edits still rebuild all geometry, chunk edits re-upload the concatenated
    buffer, per-chunk GPU edits would need fixed slots or multi-draw, high-face
    sparse volumes still do O(faces) work, one block shape per cell, slopes are
    cardinal wedges, no text commands, no material graphs/lighting/AO on
    voxels, and B4's 2D slice editor and extra paint/carve shortcuts remain
    future work. Retained WebGPU rejects voxel objects (no document texture),
    so Auto uses retained WebGL2 and explicit WebGPU falls back to CPU. Image
    import still caps the palette at 256 colours and quantises larger images to
    6 levels per channel.
26. Timeline authoring covers clips, duration/loop, per-track keys (add/delete,
    select, graph drag retime/value, scrub preview), world/inspector keyframe
    edits and state preview. B1 still owns richer curve/easing controls,
    multi-key selection/copy-paste, events, cross-fades and rig pivot/attach
    authoring; the graph draws linear/eased samples from the existing sampler.
27. Animated WebM export needs WebCodecs `VideoEncoder`, which Chromium exposes
    only in a secure context (`http://localhost`, HTTPS); on an insecure origin
    or a browser without WebCodecs, export a PNG sequence ZIP and run
    `tools/video-encode.mjs`, which prints the exact ffmpeg command when ffmpeg
    is not installed. WebM has no audio track yet.


25. World lighting is diffuse SH + direct lights only: no shadows, area lights,
    prefiltered specular environment map/reflection probe, or light cookies.
    The eight-light cap covers world lights plus material emitters. HDRI sky
    drawing is a cached equirectangular crop/panned bitmap rather than a
    per-pixel lens-correct skybox, so extreme pitch and fisheye views are
    approximate. All lit math uses gamma-2 approximation for software-GPU
    speed; unlit rendering remains exact. ENV `.exr` support is scanline
    NONE/RLE/ZIPS/ZIP only (no tiled, deep, multipart, PIZ, PXR24, B44 or DWA
    codecs), and ZIP decoding depends on standard `DecompressionStream`.
26. Retained WebGL2 supports plain SVG/raster/plane/cube faces, voxel meshes,
    procedurally mapped cubes and extrusion bands under lighting. Objects with
    material graphs (materialScene/materialRaster/materialFlatScene, displaced
    surfaces) still use the legacy CPU compositor in Rendered mode, where
    `shadeCanvasPlane` shades flat pixels and graph shaders bake lighting into
    the material texture; there is no retained lit graph-material path yet.
27. Composite definitions are per-graph documents (serialized and snapshotted),
    not a cross-project global library. Grouping refuses existing composite
    wrappers and Material output nodes rather than silently creating nested
    composite definitions; nested composite resolution is not implemented.
    Editing a composite can add/remove primitive input/output port nodes and
    edit internal primitives, but there is no dedicated port-type inspector.
28. The runtime and Lili renderer load world lighting/HDRI for shading but do
    not render the HDRI sky backdrop; the editor's Rendered mode and Rendered
    viewport exports are the only places the sky is drawn. Environment lighting
    on WebGPU falls back to lit WebGL2 in the editor rather than running lit
    WGSL shaders.


29. Camera foundation limits: multiple cameras, keyframed camera clips,
    generalized attached follow cameras, locked-direction cameras with
    action-driven 90° turns, camera-relative movement and triggerable reveal
    camera shots (enter/play/exit back to the live default pose) are
    implemented. Still missing: look-ahead/dead zones, camera zones/volumes
    with blended transitions, automatic cross-fades between camera clips,
    occlusion avoidance, camera shakes and shot-to-shot queues (a new shot
    interrupts the current one). Camera clips animate a clip's bound camera on
    the fixed clock and override an attached camera while running. The Lili
    renderer resolves the active camera, clips, attachments and shots but, like
    the retained runtime, only implements perspective/orthographic projection;
    fisheye remains an editor/export path.
30. Attachment limits: one effective parent attachment per child (first in
    list order); anchors are object/camera roots only—named SVG part attach
    points are reserved by `anchor` but not resolved yet. Attachment transforms
    do not create physics joints/constraints (attached colliders still follow
    their own runtime transform rules), and Lili entity attachment data lives
    in the scene document rather than on arbitrary Lili entities outside a
    Setpiece scene. A camera attachment is authored/edited in the inspector,
    not via a dedicated transform gizmo, and parent-space look-at overrides
    local rotation while present.
31. Input limits: action bindings and movement frames are data-driven, but the
    Controls panel only edits the built-in/default actions (extra actions can
    be authored in scene JSON; capture-next-button/key UI, contexts, action
    remapping wizard and gamepad deadzone UI are future work). Hardware remap
    profiles use Lux-Pad's localStorage ProfileStore and Save/Reset buttons;
    there is no full remap wizard panel yet. The editor vendors the full
    Lux-Pad bundle (438 KB) for out-of-box controller recognition; the exported
    Lili project also vendors that bundle while declaring `lux-pad@0.2.0`.
    Mouse/touch input and right-stick camera look are not implemented.
32. Camera-shot / timeline-event limits: reveal camera shots assume matching
    lens types across the transition (lens switches at the target end rather
    than interpolating focal families); reveal-clip timeline events are not
    fired inside the shot controller (use events on world/global camera play or
    state-machine clips). Event blocks edit start time/duration/action through
    the side panel and drag changes start time only; interval end handles are
    not drag-resizable. Event actions reuse the trigger-action executor and do
    not run arbitrary custom code directly (custom Lili plugins can listen to
    emitted timelineEvent/trigger events). Timeline event playback in the editor
    is scrub-only; firing happens in editor Play, runtime, Lili and exports.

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
