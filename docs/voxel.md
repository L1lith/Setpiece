# Voxels, light fields, shader packs and ray tracing

Voxel Studio, sparse palette volumes, block models and rendering, edit performance, Minecraft-style rules, block light, OptiFine/Iris shader pack support, day/night, and ray tracing.

## Terrain generation

Voxel Studio's **Terrain** tab generates whole terrain volumes from deterministic JS plugins. Two built-ins ship by default — Terrain Diffusion (`terrain-diffusion`) and Realistic Terrain Generation (`realistic-terrain`) — and users can add any number of plugin files through **Add plugin…**, stored under `scripts/terrain/` in the project (helpers under `scripts/terrain/lib/`). The panel includes a tinted, lazy, world-space preview map that pans in X/Z and zooms over an unbounded generated landscape; drag the selection (or its corner handles) or edit **Origin** X/Y/Z and **Size** X/Y/Z to choose the region. Opening the Terrain tool on a blank/uncommitted voxel generates a live world preview immediately; every edit, pan, move or corner resize then live-updates the voxel volume in the world view (debounced, without history), and **Generate** commits the live preview in one undo step. Origin is the world-space centre of the volume, is stored in `object.terrain.origin` and restored on re-entry; increasing Size around the same centre expands the selection while preserving existing world cells for the built-ins. Sizes go up to 512 per axis with a 16,000,000-grid / 4,000,000-output cell budget. Generator and parameter descriptions are hover `title` tooltips rather than visible paragraph text. Committed volume and `object.terrain` metadata are stored in `scene.json`. The full plugin API, preview hook, context/noise helpers, parameter types, output contract and built-in descriptions live in [terrain-plugins.md](terrain-plugins.md); `tools/terrain-check.mjs` covers it.

## Block light, shader packs and ray tracing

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

Fisheye cameras run the shader pack once per 90-degree cube face (1:1 face
resolution from the lens angular density, shared shadow map and per-face
colortex history so temporal/reflection buffers never mix faces) and composite
through the lens inverse, in both the viewport and exports; when a pack fails
or is unavailable the retained lit path adds the same day/night sun (or moon)
and sky fill. Voxel emitter collection checks the palette for `lightEmission`
before scanning cells and caches emitting positions per volume, and
packed/traced/fisheye voxel frames join the adaptive preview sampler with a 0.5
resolution floor (invariant 249). The live day/night auto-cycle is anchored to
wall time and wraps seamlessly at `cycleSeconds`; image/video exports render the
enabled shader pack with the scene's day/night time, including a dedicated
`Day/night cycle` clean-loop motion (auto-cycle animated exports advance it
deterministically too), including fisheye cameras; export results report
`shaderPack`, `shaderPackError`, `dayNightTime` and loop metadata
(invariants 251, 253, 254). Pack
aux samplers alias colortex targets (`gaux2` -> `colortex5`), so BSL water SSR
reflects the previous frame's lit scene image and follows day/night instead of
returning pure white (invariant 252).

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
them. Right-drag orbits, middle-drag/Shift-right-drag pans, wheel zooms (in
Flight mode the wheel is a lens zoom that holds the camera eye fixed) and
`Esc`/Done exits, restoring
the saved camera view, selection, selected parts and editor layout. Play must
be stopped before entering.

The toolbox uses tool approximations rather than text commands:

- **Brush:** cube / sphere / cylinder / diamond shapes (Cube at size 0 is the
  default single-cell brush); Size slider 0..16 plus a 0..32 numeric input;
  modes Place / Erase / Paint / Apply block / Smooth; Placement Automatic,
  Only while moving or Single per click; Speed slider 5..200% plus a
  0.1..10000% numeric input. While Brush is active, plain `1`–`5` select
  Place/Erase/Paint/Apply block/Smooth directly (shown in the Mode select
  tooltip and brush hint); `B` cycles forward and `Shift+B` backwards
  (wrapping), and `B` from another tool switches to Brush without changing the
  active mode. Smooth is a WorldEdit-style Y-up heightmap brush:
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
- **Select:** three modes in the Select panel: **Drag box** (live
  press-drag-release), **Corners** (WorldEdit-style: click one corner to store
  a pending anchor, orbit/pan/zoom the camera freely between clicks, then click
  the opposite corner to commit the box; Shift or Alt on either click
  adds/subtracts; Escape or clicking empty space cancels the pending corner
  without changing the selection), or **Magic wand** (connected same-colour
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
  operations above 262,144 cells. Every selection region box, the active drag
  anchor and the pending two-corner anchor/growing preview box are drawn on the
  overlay.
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
- **Palette:** palette swatches select the active colour; the shared bespoke
  colour picker (HSV/HSL/RGB, presets and eyedropper) changes it; Add appends a
  palette slot; Recolour edits the selected slot in place.
  Painting with a new hex adds it to the palette automatically.
- **Block mask:** the shared Mask section applies to Brush, Shapes,
  Select fills/replace/delete and clipboard paste/stack. Modes are Off,
  Only replace and Do not replace; the block set is toggled from palette/Air
  chips or `+ Active block`, and always contains Air (empty cells). Every edit
  checks the block currently at each target coordinate: Only replace: Air
  fills holes without overwriting, Do not replace: Air refuses new cells while
  existing blocks stay editable, Only replace: red rewrites only red cells,
  and an empty block list is a no-op. Smooth skips protected lowering cells and
  refuses raising when Air is protected (`engine/src/voxel-edit.js` mask
  helpers/options).
- **Hotbar:** the bottom bar stores Brush/Shapes setups via `+ Save` (block
  shape, active block, mode, shape, size, placement/speed and mask). Each slot
  icon shows an SVG shape glyph in the block colour, a mode abbreviation, size
  badge (`rN` or shape label), block chip and a mask badge with masked block/Air
  chips (green border Only replace, red Do not replace). Click or press
  `Alt+1`–`Alt+9` to swap (plain digits stay Brush mode hotkeys), the active
  setup is outlined, the slot × removes it, and setups persist
  in localStorage (`setpiece-voxel-hotbar-v1`). Save disables outside
  Brush/Shapes.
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
- **Cameras are right-clickable too.** Non-active camera rows show View (enter
  Camera view with that camera) and Make active, plus Rename, Duplicate, Make
  group when the object selection can be grouped, Delete N objects for the
  active object selection, and Delete camera (when more than one camera); the
  world-view camera icon menu also includes Add object. Camera icons in the
  viewport use the same hit test as double-click selection and open the camera
  menu instead of an object/empty-space menu. Camera rows are draggable to
  reorder cameras; Rename uses the inline row editor, Duplicate selects the
  copy, Delete refuses the sole camera, and each command is one undo step.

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

Measured by `tools/voxel-edit-check.mjs` (359 assertions): cube mesh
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
