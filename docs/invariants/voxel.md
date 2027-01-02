# Voxel, block model, light, shader pack and ray-tracing invariants

Numbered invariants for voxel volumes, terrain-generation plugins, meshing/greedy chunks, shapes/brushes/edits, block models and culling, palette/texture packs, Voxel Studio tools and flight controls, block/sky light, OptiFine/Iris shader packs, day/night, and WebGL2 ray tracing.

Original invariant numbers are preserved. Search by number, for example `rg "^103\\. " docs/invariants`.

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
       colour field still uses the browser's native colour input (resolved by
       invariant 265: the shared HSV/HSL/RGB picker + eyedropper replaced it),
       runtime/Lili voxel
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
     `tools/shader-pack-check.mjs` (71 assertions) generates a synthetic
     OptiFine-style pack, uploads it through the real `#world-shader-pack-file`
     input, verifies the conditional pass chain, saves the `application/zip`
     asset into `scene.json` + `assets/` and reloads it, and confirms the
     uploaded pack survives project round-trip. It also covers the
     custom-uniform evaluator, day/night scrubber/cycle/freeze controls, pack
     time uniforms and sky change, day/night persistence, fisheye pack-bypass
     shading and packed static/animated exports.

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
     the rAF cycle loop advances time in Rendered mode. The loop later became
     wall-clock anchored for seamless `cycleSeconds` loops (invariant 254).
     Time is saved in scene.json and restored by project/bundle load and undo.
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
     emission. `tools/shader-pack-check.mjs` (71 assertions) covers the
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
     isolated posts. `tools/voxel-render-check.mjs` (36 assertions) pins the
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
     Textured quad SVGs also use the retained WebGL2 fisheye path since
     invariant 283 (warp 0 through the equivalent perspective pass, higher
     warps through the six-face cube map). Packs
     were originally bypassed under fisheye because the pack projection is
     rectilinear; invariant 253 supersedes that by running the pack once per
     cube face and compositing with the same lens inverse.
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
     `tools/voxel-render-check.mjs` (36 assertions) verifies the toggle, aria
     state, HUD, controller move/look/pan/zoom, keyboard flight, flight wheel
     lens zoom holding the eye fixed, a fake off-centre pad staying disarmed
     on entry, calibration arming after centring, and right-drag orbit
     stopping on release.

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

243. **Terrain generation is a deterministic plugin contract over immutable
     voxel volumes.** `engine/src/voxel-terrain.js` validates plugin metadata,
     the six UI parameter types (`number`, `range`, `select`, `checkbox`,
     `color`, `text`), seeded noise/PRNG helpers and the output conversion to
     palette-indexed volumes. `app/terrain-plugins/catalog.js` loads the two
     built-ins (static ESM imports) plus every top-level `scripts/terrain/*.js`
     project plugin through `loadScriptModule`, so relative helper imports under
     `scripts/terrain/lib/` resolve from folder/OPFS/bundle projects without a
     bundler. Invalid files and duplicate ids are reported per file without
     disabling other plugins; a file's exports are staged before registration so
     a bad second export cannot leave half a module active. Voxel Studio exposes
     a **Terrain** tab with generator select, live preview map, Origin X/Y/Z,
     Size X/Y/Z (1–512, 16,000,000-grid cell limit, 4,000,000 output-cell
     limit), seed/random and generated parameter controls, Generate and Add
     plugin… (multi-file `.js`/`.mjs` input writing `scripts/terrain/<stem>.js`).
     Generator/parameter descriptions live in hover `title` tooltips, not
     visible paragraphs. Every input edit, pan, selection move/resize and
     corner-handle drag live-updates the voxel volume in the world view; the
     status reports `Live <size> @ <origin>`. Generate (or leaving the Terrain
     tool) commits the live session in one undo step, stores `object.terrain`
     (`apiVersion`, `pluginId`, `pluginName`, `pluginPath`, `builtin`, `seed`,
     `origin`, `dimensions`, primitive `params`) in history snapshots and
     `scene.json`, clears stale selection/clipboard, and refreshes the
     palette/studio state.
     `objectFromDocument`/`objectToDocument` and `historySnapshotKey` include
     it; bundles and Lili exports include the plugin files because they are
     project scripts, and `SETPIECE_VENDOR_FILES` lists
     `engine/src/voxel-terrain.js` plus the voxel-minecraft/light, shader-pack
     and shader-pack-gl modules imported by the vendored runtime so an exported
     project resolves every module (`files-script-check`, `lilis-check`). The
     public API exposes `terrainPlugins`, `terrainPluginState`,
     `refreshTerrainPlugins`, `importTerrainPluginFile`/`Text`,
     `generateVoxelTerrain`, `previewVoxelTerrain`,
     `previewVoxelTerrainInWorld`, `commitTerrainLivePreview` and
     `terrainLivePreviewState`. `tools/terrain-check.mjs` (97 assertions) covers
     the contract, origin/preview parity, tinted map colours and raised limits,
     both built-ins, hover descriptions, pointer pan/selection/corner-resize/zoom,
     live world updates, origin commit, UI undo/redo and palette refresh, custom
     all-type plugin generation and fallback preview, snapshot
     file/metadata/origin round-trip, relative helper imports, error isolation
     and screenshots.

244. **Terrain Diffusion uses pointwise world-space quantile fields.**
     `app/terrain-plugins/terrain-diffusion.js` is an original zero-dependency
     JS adaptation of `xandergos/terrain-diffusion` (MIT), not the learned
     PyTorch checkpoints: five perlin-fBm fields (elevation, temperature,
     temperature spread, precipitation, precipitation spread) pass through an
     analytic normal-CDF quantile map before a sea cutoff and climate-preset
     shifts, lapse cooling lowers temperature with elevation, a fixed-support
     cross kernel applies `diffusionSteps` smoothing in world coordinates, and
     slope-weighted coarse/fine detail noise restores relief, with optional
     terraced heights and desert terracotta bands. Wavelengths are fixed in
     world units and vertical bands use world Y, so preview tiles, origin
     shifts and larger selections agree exactly. At 48×24×48 seed 2026 it
     produces 31,868 cells and a 21-block palette (top columns: 914 snow, 820
     water, 227 red sand, 176 grass, 63 ice, 50 sand, 37 clay, 17 coarse dirt).
     Same seed/params are byte-identical; seed, terraces, climate preset and
     diffusion-step changes alter the digest. Preview columns match generate
     exactly at origin [32,0,-16] (0 block, 0 top mismatches); expanding
     12×12×12 to 20×20×20 at the same origin preserves all 1,440 small cells
     in the 4,000-cell volume (0 missing, 0 changed).

245. **Realistic Terrain Generation uses fixed world wavelengths and a
     world tree grid.** `app/terrain-plugins/realistic-terrain.js` is an
     original JS implementation inspired by
     `whichonespink44/Realistic-Terrain-Generation` (GPL-3.0): a continental
     land/ocean field with coast detail and land bias, regional
     climate/erosion/ridge/upland/plateau masks, a warped jittered Voronoi
     river network (`cellular2`) with channel and valley-shoulder carving,
     beaches, snow lines, steep rock, mesa terracotta strata and sparse oak
     trunk/leaf decoration sampled from a world-aligned jittered grid. All
     wavelengths are world constants (reference span 64) rather than derived
     from the selection size. At 48×24×48 seed 1337 it produces 33,456 cells
     and a 12-block palette (top columns: 891 grass, 552 water, 436 snow, 289
     leaves); seed 1 produces terracotta strata; turning trees off removes
     every trunk and leaf; river-spacing changes move valleys. Preview without
     trees matches generate exactly at origin [32,0,-16] (0 block, 0 top
     mismatches) and with trees overlays leaf canopies; expanding 12³ to 20³
     preserves all 769 cells (0 missing/changed); in the browser panel
     56×28×56 seed 1 at origin [-40,4,48] produces a rendered voxel scene.

246. **The terrain preview is an unbounded world-space tile cache and the
     selection is an origin-addressed volume.** The Terrain panel canvas draws
     48×48-sample tiles aligned to a world grid, with LOD 1/2/4/8 based on
     zoom, a 96-tile cache cap, one-generation token to discard stale async
     tiles, and a queue filtered to currently visible tiles so fast panning
     does not accumulate off-screen work. Dragging outside the selection pans
     X and Z (Shift/right-drag pans anywhere), wheel and ± zoom around the
     cursor, Center recenters, and double-click places the selection. Dragging
     inside the selection updates `origin[0]/[2]` and the X/Y/Z inputs live.
     Origin is the world-space centre of the volume (`minOrigin = origin -
     floor(dimensions/2)`), and preview tile signature covers plugin id, seed,
     selection height, origin Y and parameter JSON, clearing the cache when
     any changes. Built-ins implement `preview(ctx)` sharing `generate()`'s
     world-space column profile; uploaded plugins without `preview()` fall back
     to a bounded `generate()` sample (`fallback: true`). A pointer pan test
     moves both axes/starts new tiles, selection drag yields the expected
     rounded origin, wheel zoom switches from LOD 2 to LOD 1, origin fields
     update the selection and recenter the preview, custom plugin upload
     renders a fallback preview, and `terrain-preview.png` records the panel.

247. **Voxel texture sync tracks resyncs and Generate waits for its palette's
     layers.** `scheduleVoxelTextureSync` used to return an in-flight
     `buildVoxelTextureSet` promise built from an older ref list, so a palette
     added while decoding (e.g. Realistic Terrain's leaf/log/sand blocks right
     after Terrain Diffusion) never got a follow-up pass and rendered as flat
     fallback colours (`tile = -1`: lime `#77ab2f` leaves, tan `#b3946d` logs)
     until an unrelated reschedule happened; sequential image decodes also took
     ~1.7 s in software GL. The sync now records `voxelTextureLoadingRefs` and
     sets `voxelTextureResync` when the current refs are not covered, chaining
     one extra pass before resolving; `buildVoxelTextureSet` decodes uncached
     refs in parallel while keeping layers in sorted ref order;
     `generateVoxelTerrainForObject` registers the palette via
     `voxelBlockTableForObject` and awaits `scheduleVoxelTextureSync()` before
     resolving, and `restoreHistorySnapshot` reschedules for voxel scenes.
     `terrain-check` asserts `loading === false` with sand/terracotta/water
     refs after Terrain Diffusion and leaves/log/sand refs after Realistic
     Terrain (97 assertions), and the rendered screenshots show textured
     leaves, bark and sand.

248. **Terrain edits live-update the world view; Generate commits, limits and
     preview colours match the world.** The map preview now derives each
     block's colour from its compiled top-face texture average multiplied by
     the model tint (grass `#79c05a`, leaves `#77ab2f`, water `#3f76e4`) and
     falls back to the manifest average when the texture layer is not decoded
     yet; grass preview samples average rgb `74,119,57` versus the rendered
     world's `~79,112,55`, instead of the old grey `#9d9ea1`. Selection
     corners have 9 px hit targets with `nwse`/`nesw` cursors and drag-resize
     X/Z while keeping the opposite edge fixed; panning slides the map under
     the selection so its world origin follows the viewport. Any plugin, seed,
     parameter, origin or dimension edit and any pan/move/resize schedules a
     debounced (120 ms) single-flight `previewVoxelTerrainInWorld` that applies
     the volume without history or dirty state and reframes only on first
     preview/dimension change; `terrainLivePreviewState` exposes the session.
     Entering the Terrain tool on a blank/uncommitted voxel schedules that
     first live preview immediately after the plugin list resolves (previously
     the world stayed blank until a field was edited). Generate (or switching
     away from the Terrain tool) commits the live session in one undo step
     from the captured base snapshot, and `restoreHistorySnapshot` cancels
     in-flight previews. Limits are raised from 2M-grid/1M-output to
     16M-grid/4M-output (512 per axis, light field cap 8M): measured Realistic
     Terrain generates 192×64×192 (2.36M grid, 1.32M cells) in ~0.53 s
     raw/0.63 s normalized and meshes its 74,125 visible faces in ~0.53 s in
     Node; 256×64×256 (4.19M grid, 2.38M cells) takes ~0.79 s raw at ~244 MB
     heap. `terrain-check` (97 assertions) covers the automatic first preview,
     tinted preview colours, pan origin following, corner resize, live world
     updates before Generate, one-step undo of the live session and the raised
     limits, with `terrain-live.png` recording the live-preview panel.

249. **Large packed/fisheye voxel worlds shade correctly and hold their frame
     budget.** Three measured causes of the "large world + fisheye, 2-3 fps,
     no shading in fisheye" report were fixed together:
     - **Fisheye had no directional light.** `renderWebGL2Retained` bypasses
       the rectilinear shader-pack renderer for fisheye cameras, leaving the
       retained lit path with only authored lights; the demo scene had none, so
       fisheye was ambient-only flat colour. `engine/src/lighting.js` now owns
       `SUN_PATH_ROTATION = -40` and `dayNightSunState(timeTicks)` (the Iris/BSL
       sun-path formula already used by `shader-pack-gl.js`), and when a shader
       pack is enabled the standard lit path receives `extraLights` from
       `dayNightSunLightSpecs`: a sun (or moon) plus an opposite-horizontal sky
       fill so shadowed voxel risers stay readable instead of black. Day/night
       scrubbing changes fisheye brightness (initially via the retained fallback;
       invariant 253 now runs the pack per cube face, `shader-pack-check`: 71
       assertions; noon mean 53.3 vs midnight 17.8, MAE 35.52 on a packed voxel
       with no authored lights).
     - **Emitter collection scanned every cell every call.** `measure()` and
       every render call `currentLightingFrame()`; `collectVoxelEmitters` ran
       `voxelBlockLightInfo` per cell, costing ~650 ms/call on the operator's
       706,511-cell demo (`measure()` probe: 650 ms -> 0.5 ms). It now checks
       the palette's compiled `lightEmission` first (terrain palettes usually
       have none, so the cell loop is skipped) and caches emitting positions in
       a `WeakMap` keyed per volume by block-table signature, cell size and
       display matrix, distance-sorting a capped list per eye.
     - **Fisheye cube faces and voxel preview scale were fixed-cost.**
       `runtime/backend-webgl2.js` sized every cube face at 0.75×min(w,h)
       (675 px faces at 900 px height, ~8× the output solid angle). Faces are
       now sized to the lens angular density: `radius * (PI/2) / rimAngle`
       where `rimAngle = A + warp * (PI - A)`, clamped 128-1024 and multiplied
       by `sqrt(renderScale)` (demo: 260 px faces, ~6.7× fewer face pixels)
       with the same six-face cube-map compositing, so no per-vertex fisheye
       artifacts are reintroduced. Packed/traced/fisheye voxel frames now also
       pass through the adaptive premium sampler with a 0.5 floor (relaxing
       invariant 237's `renderScale = 1` rule only for over-budget frames;
       plain voxel frames still render at 1). `terrain-check` also asserts a
       264,033-cell volume measures in 0.1 ms (97 assertions total).

250. **Voxel Flight wheel zoom changes the lens, never the eye.** In Orbit mode
     wheel zoom scales `view.zoom`, which dollies the eye toward/away from the
     orbit target; Flight mode reused that branch, so zooming moved the
     camera position while framing a build. The Wheel handler's flight branch
     now scales `state.view.fov` by `/ exp(-deltaY * 0.0015)` clamped 10..120
     and leaves `view.zoom`, `target`, `yaw` and `pitch` untouched, so the
     derived flight eye (`target + distance / zoom * dir`) stays fixed;
     Orbit's dolly zoom still scales `view.zoom` 0.01..12. `voxel-render-check`
     wheel-zooms in and out in Flight mode and asserts FOV changes 42 -> 29.3
     -> 42 with eye drift 0.00000 (36 assertions).

251. **Exports render the enabled shader pack and the day/night cycle, and
     mesh-only fisheye scenes export on the retained GPU path.**
     `createGpuExportSession.renderFrame` drew the retained lit path without a
     `shaderPack`, so a voxel scene with lighting and BSL/Solas enabled exported
     as an unlit flat landscape (and with no authored lights, ambient-only
     darkness). It now builds `shaderPackRequest({ rendered: true, dayNightTime,
     timeSeconds })` and passes it to the export renderer (invariant 253 later
     extended the same pack-per-cube-face path to fisheye viewports and
     exports). `shaderPackRequest` accepts an explicit
     day/night time and frame clock, `shader-pack-gl.js` uses that frame clock
     instead of wall time when provided, and `exportDayNightTimeAt` maps
     exported seconds onto the viewport cycle rate (`24000 / cycleSeconds`
     ticks/s from the current `dayNight.time`) while paused/frozen scenes hold
     their authored time; animated exports snapshot the day/night settings so
     the editor's live auto-cycle loop cannot drift frame times. `exportImage`
     now reports `shaderPack`, `shaderPackError` and `dayNightTime` (plus
     `dayNight.startTime/endTime/autoCycle` for animations). The GPU export
     session no longer pre-rejects fisheye cameras: mesh-only voxel fisheye
     scenes use the retained six-face cube map (textured-quad fisheye exports
     use retained WebGL2 too since invariant 283). On the operator's
     706k-cell demo with BSL, orbit export renders all 9 pack passes at
     `timeTicks` 8980 (day) and 18000 (night); `shader-pack-check` (71
     assertions) covers packed voxel export at noon/midnight and a 2-frame
     PNG-sequence auto-cycle (6000 -> 12000, ticks 12000). Still pack exports
     render one discarded warm-up frame before capture so previous-frame
     buffers (BSL's colortex5 water reflection image) are populated like the
     live viewport.

252. **Pack aux buffers alias colortex targets (gaux2 -> colortex5), so BSL
     water SSR reflects the scene instead of white.** `bindSamplers` bound
     `gaux1`/`gaux2` to `whiteTexture`, but Iris/OptiFine `gaux1..4` alias
     `colortex4..7`. BSL's `gbuffers_water` samples `gaux2` (`SimpleReflection`
     -> `texture2D(gaux2, pos.st)`) for SSR water reflection colour/mask; with
     `gaux2` white, every reflection hit was pure white, so water glare patches
     were huge (wherever SSR hit) and stayed bright at midnight because
     `gaux2` ignored the deferred1 reflection image (which encodes the lit
     frame as `pow(color, 1/8) * 0.5` in colortex5 and is decoded with
     `pow(v * 2, 8)`). `gaux2` now binds the previous frame's colortex5 front
     texture (with the usual `texture.<pass>.*` override fallback); `gaux1/3/4`
     stay white because BSL's cloud/outline paths are not wired in the
     retained pass order. On the operator's 706k-cell BSL demo at midnight
     (18000), water reflections went from blown-out white fields to dark blue
     night reflections matching the snow/terrain exposure; static pack exports
     also render one discarded warm-up frame so the still matches the live
     viewport. `shader-pack-check` (71 assertions) adds a synthetic aux-probe
     pack where deferred1 writes `(0.25, 0.5, 0.75)` to colortex5 and a
     composite pass blits `gaux2`; the exported frame measures `(64, 128, 191)`
     where the old white binding returned `(255, 255, 255)`.

253. **Fisheye runs the shader pack once per cube face, in the viewport and in
     exports.** BSL/Solas were skipped under fisheye because their projection
     is rectilinear (`renderWebGL2Retained` passed `shaderPack = null` for
     fisheye cameras and the export path did too), so fisheye showed only the
     retained lit fallback while Orbit showed the pack. The backend fisheye
     path now feeds `shaderPackRenderer` six 90-degree face views
     (`cubeFaceView`, face size `fisheyeCubeSize` at 1:1 lens angular density
     and `sqrt(renderScale)`) with `outputFramebuffer = cube.fbo`,
     `frontFaceCW: false` (the face basis is reflected; without inverting
     winding opaque voxels get culled), and `skipShadow` on faces 1-5 (all six
     faces share the same eye/sun shadow map), then composites the cube with
     the existing fisheye inverse shader. `shader-pack-gl.js` accepts
     `outputFramebuffer`, `frontFaceCW` and `skipShadow`, and gives each face a
     separate colortex set via `historySlot` so BSL's temporal buffers
     (TAA/exposure colortex2, reflection image colortex5) persist per face
     instead of ghosting the previous face's image during the six-face loop.
     `scene3d` no longer nulls the pack request for fisheye, and the GPU export
     session passes the same pack request for fisheye cameras, so live view and
     exported stills use the identical 6-face pack path (textured-quad fisheye
     scenes are retained too since invariant 283). On the operator's 706k-cell
     BSL demo, fisheye view renders 9
     pack passes per face (85 draw calls in software GL) and BSL fish-eye
     export reports `acceleration: 'webgl2'`, `shaderPack.pack:
     BSL_v10.1.10.zip` with no error; the frame aligns with the retained
     fisheye geometry (same silhouette/centre). `shader-pack-check` (71
     assertions) enters Camera view before calling setLens/setWarp (the old
     check accidentally edited the Orbit lens and left Camera perspective),
     asserts the fisheye pack reports square face-sized buffers (128 px in the
     1100x760 harness), day/night scrubbing changes the packed fisheye frame
     (mean 53.3 vs 17.8, MAE 35.52), disabling the pack changes it (MAE 30.57),
     and fisheye export runs the pack like the viewport (pack-vs-none MAE
     77.44). `voxel-render-check` (36 assertions) adds a fisheye camera export
     marker check: viewport projection error 3.49 px, exported image centroid
     error 2.03 px on the same engine camera.

254. **Day/night cycles animate on a wall-clock loop and export as a dedicated
     clean-loop motion.** `syncDayNightLoop` accumulated capped frame deltas
     (`min(0.25, dt)`), so a 6 s cycle stretched whenever a heavy packed frame
     lowered fps and never completed in real seconds. It now anchors
     `{ time, cycleSeconds, at }` and computes
     `(anchor.time + elapsed * 24000 / cycleSeconds) % 24000`; any authored edit
     (scrub, freeze toggle, cycle length) or load re-anchors so scrubbing while
     running does not snap back, and elapsed >= cycleSeconds wraps onto the exact
     start phase. The animated export dialog adds
     `Day/night cycle · <cycleSeconds>s loop` (`motion: 'daynight'`), which
     forces a full 24 h loop even when live auto-cycle is off or frozen, defaults
     its range to `cycleSeconds`, and is preferred when no clip/state machine is
     selected and auto-cycle is on. `exportDayNightTimeAt(..., force)` drives
     it, and results report `motion: 'daynight'` plus `dayNight` fields
     `{ startTime, endTime, autoCycle, animated, loop, loopSeconds, cleanLoop }`;
     `cleanLoop` is true when the export range spans a whole cycle, and frames
     cover `[rangeStart, rangeStart + frameCount/fps)` so the frame after the
     last lands back on `startTime`. The attached 706k-cell BSL fisheye project
     was updated to `world.dayNight = { time: 6000, autoCycle: true,
     frozen: false, cycleSeconds: 6 }` (kept outside the repo as
     `out/large-world-fisheye-test-daynight-6s.setpiece.zip`): it loads running
     at a 6 s loop, its export dialog preselects `Day/night cycle · 6s loop`
     with range 0-6 (180 frames at 30 fps), and a 6-frame 1 fps fisheye BSL
     export of it returns `acceleration: 'webgl2'`, all 9 passes, no error and
     `cleanLoop: true`. `shader-pack-check` (71 assertions) adds a
     `motion: 'daynight'` export with auto-cycle off/frozen (12 frames at 2 fps,
     ticks 6000 -> 4000, next-frame wrap equals `startTime`, `cleanLoop: true`)
     and checks the export dialog option/6 s default range.

255. **Block masks (including Air) gate voxel replacement; the bottom hotbar
     saves Brush/Shapes setups with setting icons.** `engine/src/voxel-edit.js`
     defines `{ mode: 'off' | 'only' | 'except', blocks }` masks normalized by
     `normalizeVoxelBlockMask` (`air` canonicalizes null/AIR/minecraft:air,
     hex colours normalize, duplicates drop). A selected mode with zero blocks
     is preserved for the UI but acts as a no-op. `filterVoxelCellsByMask`
     checks the block currently at each target coordinate (Air for empty);
     `placeVoxelCells`, `eraseVoxelCells`, `paintVoxelCells` (including face
     paint), `replaceVoxelColor`, `pasteVoxelClipboard`, `stackVoxelClipboard`
     and `smoothVoxelCells` accept a `mask` option. Paste/stack filter
     destination coordinates before auto-grow so rejected cells cannot grow
     the volume. Smooth skips lowering when any removed cell is protected and
     skips raising when Air is protected. The studio adds a shared Mask section
     (Off / Only replace / Do not replace, Air + palette + active-block chips,
     `+ Active block`, Clear, summary) to Brush, Shapes, Select and Paint,
     hides it for Terrain, filters previews, and snapshots the mask per stroke.
     The bottom hotbar (`#voxel-hotbar`, localStorage
     `setpiece-voxel-hotbar-v1`, max 12) saves the current Brush or Shapes
     setup with `+ Save` (deduped by configuration): block shape/slope, active
     block, brush mode/shape/radius/axis/placement/speed or shape
     kind/origin/box-mode/axis, and mask. Each slot renders an SVG glyph of the
     shape in the block colour, a mode abbreviation (`PLACE`/`ERASE`/`PAINT`/
     `APPLY`/`SMTH`/`SHAPE`), size badge (`rN` or `box`/`sph`/`cyl`/`line`), a
     block chip and a mask badge (green border Only replace, red Do not
     replace) with masked block/Air chips; clicking or pressing Alt+1-9 restores
     the setup, the matching configuration outlines the slot, and × removes
     it; Save disables outside Brush/Shapes. `tools/voxel-edit-check.mjs`
     (344 assertions) covers mask normalization/semantics for
     place/erase/paint/reshape/face/replace/smooth/paste/stack, browser mask UI
     chips and mode changes, only-red blocked placement over Air, only-air
     placement, do-not-replace red erasing blue cells while protecting red,
     hotbar brush+shape save titles/icons/mask badges, click and number-key
     swapping, localStorage persistence, dedupe, slot removal and Save
     disabling; the populated hotbar screenshot is
     `out/voxel-edit-check/mask-hotbar.png`.

256. **Select supports Drag box, two-corner WorldEdit Corners and Magic wand
     modes.** The Select panel exposes three buttons (`#voxel-select-box` Drag
     box, `#voxel-select-corners` Corners, `#voxel-select-wand` Magic wand) in
     a three-column grid; Drag box keeps the press-drag-release gesture and
     `state.selectionMode` becomes `'box' | 'corners' | 'wand'`. In Corners
     mode the first click stores `state.selectCorner = { start, mode }` plus
     `state.anchor` without mutating the selection; moving the pointer draws
     the growing dashed box from the pending anchor to the hovered cell
     (`computePreviewCells` + overlay accept `selectCorner`), and the HUD asks
     for the opposite corner. Right-click/context menu leaves the pending
     corner intact so RMB orbit, Shift-RMB pan and wheel zoom work between the
     two clicks; Escape, clicking empty space, Clear, mode switches, tool
     switches and undo cancel the pending anchor without touching an existing
     selection. The second click commits `boxRegion(min, max)` using the
     second click's Shift/Alt modifier, or the first click's saved modifier
     when the second has none, so Shift on the first corner adds the completed
     box. `setSelection('corners')`, `voxelStudioState().selectionMode` and
     `selectCorner` expose the mode/pending anchor. `voxel-edit-check` (353
     assertions) adds browser checks for the three-button row, first click
     only anchoring, orbiting a right-drag between clicks while preserving the
     anchor and preview, completing the expected box through the orbited view,
     Shift-add completion, Escape cancel, and switching back to Drag box; the
     pending-box screenshot is `out/voxel-edit-check/select-corners.png`.

257. **Brush modes have direct 1-5 hotkeys plus B / Shift+B cycling, and hotbar
     slots moved to Alt+1-9.** While the Brush tool is active, plain `1`–`5`
     (Digit or Numpad) select Place, Erase, Paint, Apply block (reshape) and
     Smooth in the same order as the Mode select options; `B` cycles forward
     through that order and `Shift+B` cycles backward, wrapping, while `B` from
     another tool switches to Brush without changing the mode. The Mode label
     and select carry tooltips listing the keys and the brush panel hint
     mentions 1-5 / B / Shift+B. Because plain digits are now Brush modes,
     hotbar slot shortcuts are `Alt+1`–`Alt+9` (Digit/Numpad codes, slot titles
     show `Alt+N`); plain digits never fire a hotbar setup while brushing, so
     Alt+1 restores the saved setup and a following plain 2 only changes the
     mode. Keys avoid the Voxel Flight bindings (WASD/QE/Space/Shift/C) and
     X/Y/Z mirror. `voxel-edit-check` (359 assertions) covers direct 1-5 mode
     selection and Mode select/HUD sync, plain 1 not firing the hotbar, B
     forward/Shift+B backward wrap order, B switching from Select to Brush,
     Alt+1 applying the hotbar setup, and plain digits changing only the mode
     afterward; the brush panel screenshot is
     `out/voxel-edit-check/brush-hotkeys.png`.
