# Roadmap and known gaps

Renderer backlog, the game-authoring roadmap through the Lili playable slice and authoring suite, ordering rationale, and known gaps in priority order.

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
- Record new invariants as numbered items in the matching `docs/invariants/` file
  with measurements, and update the range table in `docs/README.md`.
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


25. World lighting is diffuse SH + direct lights: the CPU/legacy compositor
    and CPU exports now cast analytic two-sided direct-light shadows from flat
    artwork planes and cube/extrusion faces, with per-light shadow softness
    controls (0-100% / `shadowSoftness`, invariant 268-269), and retained
    WebGL2 flat planes receive the same shadows via cached 128 px receiver
    lightmaps (invariant 273). World lights and light objects support a
    shadow-only mode (`shadowOnly`, invariant 284) that casts shadows without
    illuminating, per-light opacity/colour shadow tinting (invariant 285), and
    world/per-light shadow quality LOD (64/128/256/512 px retained lightmaps
    with per-light inherit/override, invariant 286). Still unsupported: area
    lights, prefiltered
    specular environment map/reflection probe, light cookies, SVG alpha-masked
    planar shadow casters, and planar shadows on retained mesh/voxel/extrusion
    side receivers and the runtime path. The eight-light cap covers world
    lights plus material emitters. HDRI sky
    drawing is a cached equirectangular crop/panned bitmap rather than a
    per-pixel lens-correct skybox, so extreme pitch and fisheye views are
    approximate. All lit math uses gamma-2 approximation for software-GPU
    speed; unlit rendering remains exact. ENV `.exr` support is scanline
    NONE/RLE/ZIPS/ZIP only (no tiled, deep, multipart, PIZ, PXR24, B44 or DWA
    codecs), and ZIP decoding depends on standard `DecompressionStream`.
26. Retained WebGL2 supports plain SVG/raster/plane/cube faces, voxel meshes,
    procedurally mapped cubes, extrusion bands and non-displaced flat
    material-graph shape quads under lighting, plus opaque intersecting planar
    quads with depth writes and cached shadow lightmaps. Displaced graph
    materials, cube/SVG graph materials, transparent non-parallel plane pairs
    and parts/padded shadow receivers still use the legacy CPU compositor in
    Rendered mode. Material graphs on meshes/cubes still need a retained
    lit graph-material path. Shader closures (Principled BSDF and accompanying
    BSDF/shader nodes) compile into the existing surface-lighting parameters;
    transmission, coat and sheen are deterministic approximations (no true
    refraction, clear-coat normal layer or multiple-scatter), and shader nodes
    cannot yet be grouped into composites.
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

33. Camera graph limits: camera graphs run as an in-backend FBO post-process in
    the retained WebGL2 Rendered camera viewport (overlay fallback for
    CPU/WebGPU/fisheye/HDRI-visible) and as a post-process on camera
    still/animated exports (GPU shader with CPU evaluator fallback); hidden
    graph previews do not refresh on camera moves. They are not yet applied by the standalone
    `runtime/runtime.js`, Lili renderer or editor Play simulation, and material
    graphs remain authoring/editor-export data. Camera graph nodes are restricted
    to screen-space inputs (Camera image, UV, Time, procedural/color nodes);
    material-only surface inputs are hidden in the camera palette. Camera graph
    edits are project data saved with the scene, not undo-stack entries.

34. Multi-world project limits: worlds are fully separate object trees and
    world spaces with their own objects, groups, attachments, cameras,
    animations, voxel section, world environment and saved view; only the
    active world is rendered, edited, played and exported by the existing
    runtime/Lili paths. Cross-world interactions, portal/teleport links,
    shared instancing and per-world overrides of project-level assets/materials/
    scripts/play settings are not implemented yet. World operations clear the
    undo stack rather than storing undoable cross-world history; the selector
    supports add/switch/delete, with `renameWorld` available through the API
    but no inline rename control yet.


35. Camera drag performance on the attached jail-cell project (not committed):
    previously the flat material-graph plane and intersecting walls forced the
    whole scene onto the CPU compositor (~115 ms idle frame, drag p95 ~171 ms);
    it now stays on retained WebGL2 with 6 draws, 6 cached 128 px shadow
    lightmaps baked once in ~77 ms, and 16.7 ms orbit frames at full quality.
    `tools/camera-perf-check.mjs` guards the synthetic equivalent; after the
    grid-VAO fix restored all walls, SwiftShader software fill is the only
    slow part (hardware budgets remain strict). Remaining
    limits: light/material changes outside an interaction settle after 80 ms
    and rebake lightmaps (one full-quality re-bake for a jail-scale scene;
    face-camera billboard motion holds the last maps during drags/playback);
    mesh/voxel receivers have no planar shadow lightmaps; flat material graphs
    are supported only for shape objects; a retained lit path for water/part
    shadow receivers remains future work.
