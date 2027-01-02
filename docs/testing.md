# Testing protocol and environment

Probe/corpus/artwork strategy, probes and checks by subsystem, metrics, reference Inkscape selection, and headless browser/GPU environment notes.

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
- Camera checks (`node tools/camera-check.mjs`, 199 assertions): the camera
  settings popover follows the active Orbit/Camera view while the inspector FOV
  field edits the scene camera; opening the popover hides the duplicate
  inspector rows; 5 and 170 are representable; a FOV change repaints the
  viewport artwork (not just the selection overlay);
  camera-view wheel dollies without changing FOV, grows the artwork and records
  one undo step; dragging in camera view rotates the scene camera on its origin
  (zero position drift, yaw/pitch match the drag, Orbit target unchanged),
  Shift-drag pans it at content scale in the camera plane without rotating it
  or moving the Orbit target, and Shift-wheel moves it forward without changing
  FOV; Orbit view drag/shift-drag still orbit/pan its own target without moving
  the scene camera, and Orbit view Shift-wheel moves the target while leaving
  zoom alone;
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

- Voxel Studio checks: `node tools/voxel-edit-check.mjs` (359 assertions) covers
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

- Terrain generation plugin checks: `node tools/terrain-check.mjs` (97
  assertions) exercises the deterministic noise/parameter/validation contract,
  origin normalization and world-coordinate mapping, preview context/world
  sampling and no-preview generate fallback, raised limits (16M-grid / 4M-output
  constants, a 2.56M-cell grid probe and a Realistic Terrain 192×64×192 volume
  past the old 1M-cell cap), both built-in plugins (Terrain Diffusion and
  Realistic Terrain Generation, determinism, seed/parameter effects, surface
  balance, strata and trees), exact preview-vs-generated parity at a shifted
  origin, expansion around the same origin preserving every previous world cell
  (0 missing, 0 changed), tinted preview map colours for grass/leaves matching
  the world view, texture layers decoded before Generate resolves
  (sand/terracotta/water for Terrain Diffusion; leaves/log/sand for Realistic
  Terrain) so newly generated blocks never render with flat fallback colours,
  an automatic live world preview on opening the Terrain tool before any field
  is edited, a 264,033-cell Realistic Terrain volume whose `measure()`
  lighting/emitter scan stays ~0.1 ms (palette pre-check + cached emitters),
  and the browser Voxel Studio Terrain panel: built-in selection, hover
  tooltips replacing visible descriptions, parameter rows, live preview tiles,
  mouse panning in X and Z moving the selection origin and live-updating the
  world view, selection dragging updating origin inputs, corner-handle resize
  live-updating dimensions, wheel LOD zoom, explicit X/Y/Z origin generation
  with a live world preview before Generate commits, one-step UI undo/redo and
  palette refresh, custom plugin file upload covering every parameter type and
  fallback preview, project snapshot file/metadata/origin round-trip, relative
  helper imports under `scripts/terrain/lib/`, invalid plugin error isolation
  and screenshots `out/terrain-check/terrain-preview.png`,
  `terrain-live.png`, `terrain-diffusion.png`, `realistic-terrain.png` and
  `custom-plugin.png`.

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

- Demo gallery checks: `node tools/demos-check.mjs` (86 assertions) validates
  `demos/catalog.js` and all six bundled scenes/assets/thumbnails, the
  `tools/build-pages.mjs` artifact and static `/demos/` serving, category
  filters, the source modal (tabs, highlighting, line numbers, Copy/Raw and
  `?source=<id>&file=<path>` deep links), responsive desktop/mobile layout, and
  every one-click launch/Play in the real scene editor without failed requests
  or page errors; screenshots are `out/demos-check/demos.png`,
  `demos-source.png`, `demos-mobile.png` and `demos-mobile-source.png`.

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

- World/graph checks: `node tools/world-check.mjs` (133 assertions) pins HDR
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
  round-trip, composite edit/group/new/snapshot flows, object-emitter lighting
  (emitter on the viewer's side under two-sided normals), and runtime
  lit-vs-unlit frames. It writes `out/world-check/report.json` and screenshots.

- Two-sided lighting checks: `node tools/two-sided-lighting-check.mjs` (12
  assertions) covers the shared CPU oracle's viewer-facing normal flip
  (identical factor 1.248 from either side, 0.0000 for a light behind the
  visible face, ambient-only 0.200), a real scene light object on the viewer
  side vs behind a shape plane, 180° plane rotation invariance in retained
  WebGL2 export (239.4 both orientations with light in front; 55.7 both with
  light behind; 0 changed pixels), CPU compositor parity (248.0/55.7 vs
  239.4/55.7), and writes `out/two-sided-light-check/two-sided-light.png`.

- Direct-light shadow checks: `node tools/shadow-check.mjs` (29 assertions)
  covers the shared oracle for point/directional/spot shadows, ambient survival,
  self-receiver skip, two-sided occluders, query-side cone misses, and analytic
  soft penumbra gradients (hard inside/outside 0.100/1.984, softness 0.8
  inside/outside 1.001/1.120 and monotonic ramp; prepared default softness
  0.35; grazing side-plane corner stays rounded 1.713 vs 1.713, and the same
  side plane's floor penumbra stays a broad gradient 1.01, 0.87, 0.72, 0.55,
  0.38, 0.21 rather than a hard stripe). A synthetic intersecting scene now
  remains on retained WebGL2 with baked shadow lightmaps (no fallback/reason)
  and exports with `acceleration: "webgl2"`; point and light-object
  spot/point shadows measure shadow luma 58.0 vs lit 204.3, blocker 226.4;
  hiding the blocker restores 224.6 and unlit equality is 150.7. Camera
  movement reuses the baked lightmaps (4 bakes, ~55-77 ms one-time; orbit
  leaves bake count unchanged); walls on the 30-segment receiver grid stay
  drawn in the live viewport (wall 212.8, side wall 213.1). Live viewport
  hiding/restoring the blocker gives 58.0 -> 224.7 -> 58.0. Softness controls
  are exercised end to end: inspector default 35%, slider 0 -> 100 mirrors the
  number field and writes `shadowSoftness` 1, hard edge 87.6/219.5 becomes
  gradient 168.3/175.6, and the world card Shadow % 35 -> 85 stores 0.85 and
  feeds prepared lighting.
  Screenshots: `out/shadow-check/point-shadow.png`, `no-blocker.png`,
  `spot-light-object.png`, `point-light-object.png`, `viewport-shadow.png`,
  `softness-inspector.png` and `softness-controls.png`.

- Shadow-only light checks: `node tools/shadow-only-light-check.mjs`
  (16 assertions) covers `shadowOnly` normalization, `prepareLighting` +
  `lightingUniforms.shadowOnly` packing, CPU semantics (unblocked lit factor
  0.100 equals ambient 0.100; blocked floor drops to 0.000; normal mode lights
  to 1.729 while leaving ambient 0.100 in shadow; spot cone miss stays at
  ambient; soft 0.8 penumbra gradient 0.000, 0.012, 0.029, 0.045, 0.058) and
  GLSL/graph flag wiring. Browser checks on a floor/blocker/point-light scene
  verify world-light and light-object shadow-only mode in retained WebGL2
  (baseline luma 58.0/58.0 -> shadow 0.0, unblocked 58.0; normal mode
  unblocked 215.3/shadowed 58.0), CPU parity (GPU 0.0/58.0 vs CPU 0.0/58.0),
  the world card `[data-world-field="shadowOnly"]` checkbox, the light
  inspector `#light-shadow-only` checkbox, and scene.json round-trips for
  both light kinds. Screenshot: `out/shadow-only-light-check/shadow-only-light.png`.

- Light shadow quality and opacity checks:
  `node tools/light-shadow-quality-check.mjs` (23 assertions) covers
  `shadowQuality` world levels (`low`/`medium`/`high`/`ultra` -> 64/128/256/
  512 px lightmaps and 16/32/48/64 grid caps), per-light `inherit`/override
  normalization and strongest-light resolution, opacity premultiplication in
  `prepareLighting` (normal opacity factors 0.10/1.35/2.60; shadow-only
  0.000/0.031/0.150; red shadow 0.00/0.15/0.15), light-object specs and
  scene.json round-trips. Browser: default retained Medium stays 128 px / grid
  32; world `#world-shadow-quality` Low bakes 64 px / grid 16, High 256/48,
  Ultra 512/60 in 120-185 ms one-time, and Ultra vs Low changes 1,436 rendered
  penumbra pixels; world-card per-light Quality High overrides world Ultra
  (256 px), single-light Low overrides world Ultra (64 px), and Inherit
  follows the world setting. Shadow-only white light renders shadow luma 0
  vs baseline 58, red light yields shadow RGB `[0,57,71]`, opacity fades the
  cast shadow 0 -> 35 -> 58; world-card Opacity 50% dims normal lit floor
  from 215 to luma 161; light inspector Opacity/Quality edit the light object.
  Screenshot: `out/light-shadow-quality-check/light-shadow-quality.png`.

- Raster cutout, billboard crop and retained-fisheye checks:
  `node tools/raster-shadow-check.mjs` (11 assertions) generates synthetic
  project fixtures under `out/raster-shadow-check/` (never committed assets).
  Project-loaded raster objects wire `imageDecoder` and stay on retained
  WebGL2 (`glReason: null`, no `raster-decoder`); an asymmetric top-left opaque
  PNG quadrant casts a shadow only where opaque (floor luma 44.0 under the
  opaque quadrant vs 197.2 behind the transparent quadrant); enabling
  face-camera mode and orbiting 14 moves keeps lightmap bakes flat (4 before /
  4 during, ~31 ms avg / ~21 ms median on SwiftShader) and triggers one settled
  rebake on release (4 -> 6, retained frame 0.2 ms). The fisheye Camera-view
  fixture now stays retained with textured raster quads (`glReason null`, 2
  draws, <1 ms backend) and draws the full rotated billboard (96,061 red px /
  112,239 projected, ratio 0.856); forcing the CPU renderer keeps the old crop
  regression covered (ratio 0.856; the pre-fix crop rect gave 74,054 px /
  0.660). Camera export of the same textured-quad fisheye fixture reports
  `acceleration: "webgl2"` with the full red billboard. Pure oracle checks cover
  boolean/numeric alpha masks and soft cutout coverage gradient (2.45 → 2.00 →
  2.00 → 0.57). Screenshots:
  `out/raster-shadow-check/cutout-shadow.png`, `billboard-camera.png` and
  `billboard-camera-cpu.png`.

- Shader-node checks: `node tools/shader-nodes-check.mjs` (31 assertions)
  covers Principled BSDF and its 16 accompanying closures/utilities, palette
  filtering (camera graph hides material-only nodes), template loading and
  fitting, shader-socket wiring into Material output Surface, CPU/GPU preview
  parity (Principled 0.0 MAE, Mix Shader 0.30, Glass 0.0, combined utility graph
  0.03; max channel delta ≤2), blackbody 2000 K → 9000 K shift, Fresnel F0
  0.04 head-on → 1 grazing, Mapping scale/rotation/location, Bump/Normal Map
  normals, Mix/Add Shader closure blending and emission-strength compilation.
  Screenshot: `out/shader-nodes-check/principled-graph.png`.

- Camera graph checks: `node tools/camera-graph-check.mjs` (29 assertions)
  covers Camera output replacing Material output for cameras, Camera image UV
  orientation and pixel sampling, Invert exact RGB inversion with alpha
  preservation, Film Grain modest change with alpha preserved (mean diff 7.25
  on the unit source), Time-driven camera graphs, schema deep-clone/round-trip
  of `camera.graph`, the camera-only Add/Templates menus (Film Grain, Color
  Grade, Invert), graph title and target switching back to a Material graph,
  viewport activation/preview capture, film grain export (mean diff 20.60 over
  76,800 px), exact invert export (max channel error 1), Editor-style and
  orbit exports staying unaffected, CPU fallback parity, project bundle
  round-trip and active effect after reload. Screenshots:
  `out/camera-graph-check/camera-grain.png` and `camera-graph-editor.png`.

- Multi-world project checks: `node tools/multi-world-check.mjs` (24
  assertions) covers disabled-by-default settings (`Enable Multi-World
  Project` unchecked, selector hidden), schema normalization/deep-clone and
  legacy documents without a `worlds` section, enabling from the current scene
  (World 1), additive World 2 creation, independent object trees with globally
  unique object ids, per-world groups, per-world lighting settings reflected in
  the World panel, selector switching back/forward, undo history clearing on
  world changes, imported SVG assets surviving world round-trips, hiding the
  selector while retaining worlds when disabled, `scene.json` saving all worlds
  with independent environment settings while mirroring the active world in
  top-level fields, project bundle reload restoring worlds/selector/assets, and
  deleting the active world falling back to the remaining world. Screenshot:
  `out/multi-world-check/world-switcher.png`.

- First-selected alignment checks: `node tools/align-first-check.mjs` (7
  assertions) covers the `Relative to` menu order (`Selection`, `First
  selected`, `Last selected`, `Origin`), aligning the rest of a two-plane
  selection to the first-selected plane while leaving it fixed, undo, Last
  selected still anchoring the primary/last plane, First selected anchor-edge
  alignment, and swapped selection order.
- Camera outliner checks: `node tools/camera-outliner-check.mjs` (14
  assertions) covers View/Make group/selection-aware Delete 2 objects in the
  camera context menu, grouping selected objects from the camera menu, group
  menu Delete 2 objects, deleting objects while a camera is primary and keeping
  the camera selected, View activating the camera and entering Camera view
  (omitted once active), draggable camera rows, camera row drag reorder, and
  undo of the reorder.
- Disable-lighting checks: `node tools/object-lighting-check.mjs` (14
  assertions) covers the object inspector toggle (hidden for camera), live
  WebGL2 rendered export matching Editor colours when disabled ([120,148,184]
  vs lit [195,240,255]), CPU fallback parity, scene.json persistence, one undo
  step plus undo/redo, camera selection hiding the row, and project bundle
  round-trip.
- Transform modal checks: `node tools/transform-modal-check.mjs` (19
  assertions) covers pure numeric modal transforms (Grab X 12.5, unconstrained
  Grab -> world X, Rotate Z 90°, Scale X 2, camera FOV), G X 10 Enter live
  preview/commit, G→R and G→S switching preserving axis locks with exact
  rotation/scale, negative decimal entry with mid-entry axis lock, switching
  mid-drag resetting the preview, Escape cancel, and camera G Y 15 Enter.
- Camera performance checks: `node tools/camera-perf-check.mjs` (12 assertions)
  builds a jail-like scene (intersecting planes, three lights, soft shadows,
  toon-gradient material shape) and asserts retained WebGL2 with no fallback,
  material surface retention, 5 shadow lightmaps baked once (~77-158 ms on
  loaded SwiftShader), all receiver grid sizes staying drawn after caching
  (wall luma 158.9 at [667,479]), orbit drag reusing lightmaps, full-quality
  release 0.2-0.5 ms, camera-view scene-camera drag reusing lightmaps, a
  camera-invert graph running as an in-backend FBO post-process with
  backendApplied true / previewActive false, and softness edits
  invalidating/rebaking lightmaps. Hardware GPUs must hold the strict 60 FPS
  budgets (orbit median <=20 / avg <=24, camera drag avg <=30, camera graph
  avg <=36); the SwiftShader software fallback used by CI is exempt per
  AGENTS.md and gets documented regression budgets (orbit median <=26 / avg
  <=44, camera drag avg <=85, camera graph avg <=95). Measured SwiftShader
  with all walls now visible: orbit median 16.8-22.2 ms / avg 26.2-31.9 ms /
  backend max 5.9-6.1 ms; camera-view drag avg 43.6-55.9 ms; camera graph
  effect drag avg 53.9-59.8 ms / backend max 0.7-1.5 ms.

- Plane clipping checks: `node tools/plane-clipping-check.mjs` (8 assertions)
  covers parallel-plane ordering and near-plane culling in both retained WebGL2
  and CPU paths. Two horizontal 100×100 planes with the upper plane offset in +X
  are sampled at an overlap point across a 9-yaw sweep: every visible overlap
  pixel stays upper-plane blue `(32, 64, 208)` after the plane-distance sort
  (20,926 red / 9,136 blue px overall). The near-plane fixture is a 1000×1000
  floor with its centre ~93 units behind the camera while its visible area fills
  the lower viewport; the old centre-depth filter dropped it entirely, and the
  fixed check measures 24,768 red px in the lower patch. CPU viewport samples
  match retained WebGL2, and screenshots are written to
  `out/plane-clipping-check/parallel-planes.png` and
  `out/plane-clipping-check/near-plane-floor.png`.

- Shared color picker checks: `node tools/color-picker-check.mjs` (28
  assertions) covers hex/HSV/HSL conversion round-trips, every static color
  input hidden as a value/event bridge with a custom trigger, dynamic
  auto-enhancement through the MutationObserver, and the same single `.sp-color-picker`
  popover reused on the world ambient swatch (30×24), world light cards (bar with
  hex label), light inspector, extrusion side color (bar, 196×24), timeline color
  field (`hidden` mirror on the bridge), voxel palette (34×28), and graph node
  color control (portaled beside the node). It exercises the HSV plane drag
  (`#403030`, 5 input / 1 change events), HSL numeric entry (`#47b4eb` synced to
  `#light-color-hex`), RGB gradient sliders (`#ff8000`), preset chips, 3-digit
  hex entry, programmatic value sync, mode persistence in
  `localStorage.setItem('setpiece.colorPickerMode')`, eyedropper API result and
  cancel, DOM/canvas fallback sampling (`#123456`), outside-click/Escape close
  and inspector persistence (the inspector outside-pointerdown rule ignores
  `.sp-color-picker`/`.sp-color-field`). Screenshots:
  `out/color-picker-check/light-hsv.png`, `light-hsl.png`, `light-rgb.png`,
  `world-panel.png`, `side-picker.png`, `timeline-picker.png`,
  `voxel-picker.png` and `graph-picker.png`.

- Circular rotation checks: `node tools/rotation-check.mjs` (8 assertions)
  waits for real 0.35-quality legacy/CPU preview frames between every pointer
  step on a CPU-fallback cube, proving the orbit angles still advance
  `-90, -180, -270, -360, -450, -540, -630, -720`, matrices match across turns
  (`step5/25` and `step10/30` diff 0.00000), the 450° matrix differs from
  identity by 0.982, and 18 pointer moves are forwarded while crossing the
  inspector. It also checks retained WebGL2 logo rotation (`-360°`), camera-view
  camera rotation around the forward-axis screen centre (`-360°`), and writes
  `out/rotation-check/camera-view-rotation.png`.

- Outliner group context-menu checks: `node tools/group-menu-check.mjs` (14
  assertions) covers single-object menus omitting Make group, two selected
  objects offering Make group and creating one group (undo restores the prior
  groups), Ctrl-selected group rows tracked in `selectedGroups`, wrapping two
  selected group rows as nested groups without flattening members, right-clicking
  a group while another object is selected still offering Ungroup, one-step undo
  of Ungroup, group + loose object Make group nesting only the group and adding
  the loose object, and nested-group Ungroup promoting direct children one level.
  Screenshots: `out/group-menu-check/object-make-group.png` and `group-menu.png`.

- Light object checks: `node tools/light-object-check.mjs` (54 assertions)
  covers light normalization/clamping (including default/clamped shadow
  softness 0.35), camera-style aim and directional
  conventions, colour/brightness interpolation, `prepareLighting` integration,
  scene schema and project-bundle round-trips, the **+ Light** button and
  inspector controls (type/color/brightness/range/cone/penumbra/softness/enabled),
  automatic type-based naming (Spot Light / Point Light / Sun Light, numbering,
  custom-name override via renameObject/updateLight and `lightAutoName`
  persistence), light gizmo overlay and viewport picking, rendered pixel
  changes for red vs off vs blue lights, timeline UI keys for
  Color/Brightness/Position, preview sampling into the lighting frame,
  inspector key writing (color/brightness/position/rotation) at the playhead,
  animated png-sequence export of a live light clip, and project reload
  persistence. Screenshots: `out/light-object-check/light-editor.png`,
  `light-timeline.png`, `light-rendered-red.png` and
  `light-rendered-dark.png`.

- Size unit checks: `node tools/size-units-check.mjs` (29 assertions) covers
  the inspector Size row defaulting to absolute world units, cube/shape/
  extrusion/SVG-part native dimensions, world↔relative conversion, world bounds
  changes, undo, hidden rows for camera/light, the `#size-units-toggle` icon
  and `localStorage` preference, timeline scale preview display and playhead
  key writing, pinned inspector card toggle conversion, and the clean-cube
  World (160×110×80, ruler icon) vs Relative (1.6×1.1×0.8, pressed resize icon)
  screenshots `out/size-units-check/size-world.png`, `size-relative.png` and
  `size-part.png`.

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
