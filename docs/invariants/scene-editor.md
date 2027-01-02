# Scene editor, outliner, tools and export invariants

Numbered invariants for selection, multi-selection, alignment, outliner/groups, undo, modal transforms, extrusion, part editing/timeline, image/MP4 export, raster drops, project files and homepage/deployment behavior.

Original invariant numbers are preserved. Search by number, for example `rg "^103\\. " docs/invariants`.

29. **An editor's selection has to span document siblings, and a multi-selection
    needs one pivot.** The DeepSand shackle, body and stripes look nested but are
    siblings in the SVG, so lifting the body alone leaves the other two behind.
    Shift-click multi-selection spans them, and the scene editor now has
    explicit groups in the outliner; the selected parts must rotate about the
    union centre, not each about its own centre, or the shackle and body
    visibly separate.
    `sharedPivot` stores that hinge with the transform so changing the selection
    later does not shift an already-placed part.

32. **A modal transform starts from a stored matrix, not from the last frame.**
    `G`/`R`/`S` keep `startMatrix` and rebuild from it on every mouse move;
    applying a delta to the live matrix accumulates rounding and makes cancel
    impossible. Axis locking is just the same rebuild with a constrained delta.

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

94. **A collapsed sidebar must leave its toggle visible, not hide with the
    panel.** The 292 px aside clips its content and animates width/flex-basis;
    the toggle is a fixed sibling so it can move from `left: 252px` to
    `left: 8px` while the menu disappears. The canvas `ResizeObserver` must
    wait until the width transition settles (160 ms debounce). Resizing every
    frame cleared the bitmap and showed a black flash; resizing only at the end
    leaves the old bitmap stretched for the 240 ms transition, then the final
    frame is crisp.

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

258. **`/demos/` gallery launches bundled projects in one click and exposes
     editable source.** `demos/catalog.js` defines categories All / Playable /
     3D / Voxel / Animation and six demos (`slice`, `neon-runner`,
     `solar-orrery`, `voxel-harbor`, `form-material`, `fisheye-arcade`), each
     with `demos/<id>/scene.json`, SVG assets, a 1200×750 WebP thumbnail in
     `demos/thumbs/`, launch/editor URLs (`/app/scene.html?demo=<id>` plus
     `&play=1` for playables), tags, accent and source files. `demos/index.html`
     and `demos/demos.js` render the responsive card/filter gallery in the
     homepage style, Play/Launch and Source actions, `?source=<id>&file=<path>`
     deep links, and a source modal with file tabs, syntax highlighting, line
     numbers, Copy/Raw and Open editor/Launch. Root `index.html` adds Demos to
     the nav and footer (mobile nav sizing narrowed to keep GitHub visible).
     `tools/serve.mjs` serves `.webp` and maps `/demos` to `/demos/index.html`;
     `tools/build-pages.mjs` includes `demos` in `SITE_DIRS` so GitHub Pages
     deploys scenes and thumbnails. `tools/build-demo-projects.mjs` rebuilds the
     demo scenes/assets, `tools/build-demo-thumbnails.mjs` recaptures the WebP
     previews, and `tools/demos-check.mjs` (86 assertions) checks catalog truth,
     scenes/assets/thumbs, Pages artifact static serving, filters, source modal
     and deep links, and launches all six demos in the real scene editor
     (playables through Play) with no failed requests or page errors; screenshots
     are `out/demos-check/demos.png`, `demos-source.png`, `demos-mobile.png` and
     `demos-mobile-source.png`.

261. **Object Size inputs default to absolute world units, with a Relative scale
     toggle.** `objectNativeDimensions` maps each object kind to its world
     dimensions at scale 1: cubes/voxels use `object.size` [w,h,d], extrusions
     use [size[0], size[1], `object.depth`], planar SVG/raster/shape objects use
     their native width × height with a 1-unit Z base, and selected SVG parts
     use `partUserBoundsAt(object, part, {})` multiplied by the object matrix's
     decomposed scale. The inspector `#scale-row` now displays
     `native * matrixScale` when `state.sizeUnits === 'world'` (default) and the
     raw matrix scale when `'scale'`; `sizeDisplayFromScale` /
     `sizeScaleFromDisplay` convert both ways with a 0.001 minimum. Editing a
     world value writes `scale = world / native` and composes with the existing
     object/part/attachment/timeline-key paths rather than mutating native
     geometry, so rendered bounds change by exactly the entered dimension.
     Checked numbers: slice cube floor-main 400×20×400 -> world X 600 writes
     scale 1.5 and bounds [600,20,400]; relative Y 2.5 -> bounds [600,50,400];
     world Z 300; planar return-door 10×56; SVG part legs 18×10 -> world X 36
     writes part scale 2, and with object scale 2 reports 72; extrusion star
     depth 70 -> entry 140 writes bounds Z 140; timeline preview at scale 1.5
     displays 600 and editing world X 800 writes key `[2,1,1]` at 0.5s; clean
     cube 160×110×80 switches to 1.6×1.1×0.8 with unchanged bounds. The compact
     `#size-units-toggle` icon button in the `#scale-row` label cell (ruler icon
     = world units, pressed resize-arrow icon = relative scale; `Size`/`Scale`
     row label and input steps/tooltips switch with it) saves a whole row, is
     hidden with the Size row for cameras and lights, persisted in `localStorage`
     `setpiece.sizeUnits`, cloned into pinned object cards (toggle clicks and
     pinned edits convert both), and exposed as `sizeUnits()/setSizeUnits()`.
     `tools/size-units-check.mjs` (29 assertions) guards all of the above plus
     undo and unit-preference reset; screenshots are
     `out/size-units-check/size-world.png`, `size-relative.png` and
     `size-part.png`.

265. **Every editor color field uses one bespoke shared picker, never the
     browser color dialog.** `app/color-picker.js` (plain ESM, zero deps)
     exports hex/HSV/HSL/RGB conversions plus `enhanceColorInput(s)`,
     `installColorPickers`, `openColorPicker`, `closeColorPicker`,
     `syncOpenColorPicker`, `isPickerOpenFor`, `sampleColorAtPoint` and
     `getMode/setMode`; the API is shared with the bundled graph editor through
     `globalThis.__setpieceColorPickerApi` so one hidden `.sp-color-picker`
     popover serves every surface. Original `<input type="color">` elements stay
     in the DOM as hidden `.sp-color-source` bridges: ids, `type`, `.value`
     property writes (shadowed to refresh the trigger), `input`/`change`
     events, terrain-plugin control-type checks and all existing listeners keep
     working. `installColorPickers` wraps static inputs and observes added DOM
     nodes so world light cards, terrain plugin `color` params and voxel rows are
     auto-enhanced; `hidden`/`disabled` attributes mirror onto the wrapper.
     Layout variants: `bar` (chip + live hex label) for extrusion Side color
     (196×24), timeline Color (212×25) and world light cards (94×25); `swatch`
     (chip fills the cell beside the linked hex field) for the light inspector;
     `compact` for world ambient (30×24), terrain params (36×24) and voxel
     palette (34×28). The popover provides HSV and HSL modes (2D field with
     pointer drag and arrow keys, hue slider, H/S/V or H/S/L numeric inputs),
     RGB mode (three gradient channel sliders + numbers), editable hex, a
     preview swatch plus ten preset chips, and an eyedropper using
     `window.EyeDropper` (AbortError ignored) with a
     page-sampling fallback (canvas pixel, then DOM background, crosshair hint,
     Esc cancel). Drags emit `input` live and `change` on release; presets and
     eyedropper emit both; Escape/outside pointerdown close; mode persists in
     `localStorage` `setpiece.colorPickerMode`; positioning keeps the popover
     inside the viewport below the trigger or beside a graph node. The scene
     inspector's outside-pointerdown capture rule must ignore
     `.sp-color-picker`/`.sp-color-field`, otherwise clicking the portaled
     popover dismisses the inspector and its trigger disappears (reproduced and
     fixed). `tools/color-picker-check.mjs` (28 assertions) covers conversions,
     all surfaces, dynamic enhancement, mode persistence, eyedropper/fallback,
     HSV drag (`#403030`, 5 input / 1 change events), HSL (`#47b4eb`),
     RGB (`#ff8000`), 3-digit hex, programmatic sync and graph HSL
     (`#dd3cdd`); screenshots `out/color-picker-check/light-hsv.png`,
     `light-hsl.png`, `light-rgb.png`, `world-panel.png`, `side-picker.png`,
     `timeline-picker.png`, `voxel-picker.png` and `graph-picker.png`.

266. **Circular modal rotation tracks canvas CSS coordinates, never preview
     render-buffer pixels.** Invariant 173 tracks pointer orbits around the
     projected pivot, but `updateModalRotation` converted pointer samples and
     the pivot into `state.last.width/height` pixels. That was stable only on
     the retained WebGL2 path (which calls `frameContext(1)`). On a CPU-fallback
     scene (e.g. a cube), `requestRender(0.35)` in `updateModal` scales the
     legacy frame buffer and camera to 0.35 mid-drag: the first preview frame
     left the stored pivot and previous point at full-resolution coordinates
     while later pointer samples were scaled, causing a one-time jump (~150°)
     and then a nearly frozen orbit. `pointerToCanvasPoint` now returns canvas
     CSS coordinates and `renderPointToCanvasPoint` maps the current camera
     projection through `state.last.width/height` into the same CSS space, so
     adaptive quality changes cannot rescale the tracking state. Camera
     rotation while viewing through that camera projects the forward axis point
     100 units ahead when the eye itself cannot project (view z = 0), giving the
     screen centre as pivot. `tools/rotation-check.mjs` (8 assertions) waits for
     real preview frames every 30 ms during a CPU-fallback cube orbit: angles
     advance `-90..-720` in 90° steps, step5/25 and step10/30 matrix diffs are
     0.00000, the 450° matrix differs from identity by 0.982, 18 panel-crossing
     moves are forwarded, retained WebGL2 logo rotation stays `-360°`, and
     camera-view camera rotation reaches `-360°`; screenshot
     `out/rotation-check/camera-view-rotation.png`. Existing demo-check circles
     moved synchronously without waiting for a frame, which is why the
     regression was not caught there.

267. **Outliner object/group context menus expose Make group and Ungroup.**
     `state.selectedGroups` records group rows explicitly selected by the
     outliner (initialized in `editor/store.js`, captured/restored by history,
     cleared by object/camera/exact selection, and pruned whenever descendants
     leave `selectedIds`). `finishListSelection` derives topmost group rows from
     range selections; `toggleListEntry` adds/removes Ctrl-selected group rows.
     `selectedSelectionUnits` counts each validated selected group once plus
     loose selected objects not covered by those groups. Right-clicking a
     selected object row or group row shows **Make group** (`make-group`) when
     at least two units are selected; `groupSelectedObjects` wraps selected group
     rows as nested children of a new group instead of flattening their members,
     keeps loose objects' memberships relative to selected groups, and selects
     the new group; the pure-object path keeps its previous grouping semantics.
     Right-clicking any group row always shows **Ungroup** (`ungroup`),
     independent of the current selection; `ungroupGroupData` promotes direct
     objects and child groups one level to the group's parent and removes the
     group in one history step, and the toolbar Ungroup uses the same data path
     when groups are selected. `tools/group-menu-check.mjs` (14 assertions)
     covers absence on single selection, object/group Make group, sibling group
     wrapping, group + loose object nesting, nested one-level Ungroup, unrelated
     selection Ungroup, and undo; screenshots
     `out/group-menu-check/object-make-group.png` and `group-menu.png`.

270. **Cameras own camera graphs with Camera output/Camera image, not material
     graphs.** Every camera record can carry `graph` (persisted under both
     `camera` and `cameras[]` via `normalizeCameraDocument`/`normalizeCameraRecord`,
     deep-cloned in history snapshots). Selecting a camera targets its graph
     instead of clearing the graph editor, and `emptyGraphDoc('camera')` starts
     with one Camera output node; object graphs still start with Material output.
     `app/graph/nodes.js` adds `cameraImage` (rendered frame colour + alpha at
     graph UV) and `cameraOutput` (Image + Alpha); the graph editor exposes a
     target kind (`setTargetKind`), filters Material output/camera-only nodes and
     templates by owner, titles the graph `Camera graph`, and previews camera
     graphs over the captured camera view. Camera output is active only when its
     Image input is connected. `app/graph/evaluate.js` samples the source image
     in graph UV orientation and evaluates Camera output without lighting;
     `compile-glsl.js` compiles the same graph to a WebGL2 post-process shader
     (`u_camera_image`, `u_time`) with a full-screen renderer. Scene3d saves the
     camera graph on preview and before exports. In the Rendered camera view the
     retained WebGL2 backend renders the scene into an FBO texture and runs the
     camera-graph shader to the canvas (no CPU readback; invariant 279), while
     CPU/WebGPU/fisheye paths keep the `#camera-effect-view` overlay with CPU
     fallback; camera still and animated exports apply the effect after both
     GPU-session and CPU compositor paths, and Editor-style and orbit exports
     ignore it. Templates
     add Film Grain, Color Grade and Invert. Measured: `tools/camera-graph-check.mjs`
     (29 assertions) verifies Camera output initial node, UV sampling exactness,
     Invert exact RGB/alpha (max export error 1), Film Grain mean diff 7.25 on
     the unit source and 20.60 over 76,800 export px, Time animation, schema
     deep-clone/round-trip, camera-only Add/Templates menus, target switching,
     viewport activation/preview capture, CPU fallback parity (`[235,215,165,255]`),
     Editor/orbit export invariance (0 changed px), and project bundle reload;
     screenshots `out/camera-graph-check/camera-grain.png` and
     `camera-graph-editor.png`. Limitations: Post-process runs in editor camera
     view and camera exports, not standalone runtime/Lili/Play; camera graphs
     are project data rather than undo entries.

271. **Multi-world projects are opt-in and keep object trees and world space
     separate.** `Enable Multi-World Project` defaults off; while off the
     sidebar world selector is hidden and legacy scene documents have no
     `worlds` section. Enabling initializes World 1 from the current scene and
     reveals the sidebar `World` selector with `+ World` and delete controls.
     Each world owns objects, groups, attachments, cameras/camera clips/shots,
     colliders/triggers, animations/state machines/rig, voxel section, world
     environment and saved view; assets, materials, scripts, input and play
     settings remain project-level, and object ids stay globally unique.
     Active world data lives in the existing editor state fields; inactive
     worlds keep prebuilt runtime payloads in `state.multiWorldWorlds`, and
     switching captures the active payload then applies the target payload
     synchronously. `scene.json` stores an optional
     `worlds: { enabled, activeWorldId, worlds: [...] }` section while top-level
     fields mirror the active world; schema normalization deep-clones world
     payloads, de-duplicates ids and fills defaults, and legacy docs remain
     without the section. All worlds' object and HDRI/shader-pack assets are
     collected into the project manifest/bundle, and all inactive worlds are
     prebuilt and their environments preloaded during scene load. Adding,
     switching, or deleting worlds clears undo/redo so history cannot leak
     between worlds; deleting the active world falls back to a neighbor and the
     last world cannot be deleted. Scripted API: `setMultiWorldEnabled`,
     `worlds`, `addWorld`, `switchWorld`, `removeWorld`, `renameWorld`,
     `measure().multiWorld`. Measured: `tools/multi-world-check.mjs` (24
     assertions) covers defaults/hidden selector, schema de-dup/deep-clone,
     enabling World 1, adding empty World 2, independent object ids/groups/
     lighting, UI selector switching, history clearing, imported SVG asset
     round-trip, disable/re-enable retention, `scene.json` worlds + active
     mirror, bundle reload restoring active world and assets, and active-world
     deletion; screenshot `out/multi-world-check/world-switcher.png`.
     Limitation: only the active world is rendered/played/exported; runtime/
     Lili ignore alternate worlds, world operations are not undoable, and
     cross-world interactions are future work.


274. **Alignment offers a First selected relative anchor mirroring Last
     selected.** `#align-relative` order is Selection, First selected, Last
     selected, Origin. `firstSelectionEntry()` returns the first ordered
     `selectionEntries()` part/object item (camera last when present);
     `alignSelected` sets target bounds to that unit and excludes it from the
     moving set when `relative === 'first'`, while `alignSelectedToAnchor` uses
     First selected as its anchor and Last selected keeps the primary/last
     item. `tools/align-first-check.mjs` (7 assertions) covers menu order,
     first-anchored align leaving the first-selected object fixed, undo, Last
     selected parity, first-selected anchor-edge alignment, and swapped
     selection order.

275. **Camera and group outliner menus are selection-aware, camera rows carry
     View, and cameras reorder by drag.** Right-clicking a non-active camera
     adds **View** (`camera-view`, selects/activates the camera and enters
     Camera view) alongside **Make active**; View is omitted when that camera is
     already active. The camera context menu shows **Make group** when
     `canMakeGroupSelection()` and **Delete N objects** whenever selected object
     ids exist (action `delete-selected-objects`, label uses object count).
     Group menus also show Delete N objects for their active selection.
     `deleteSelectedObject()` no longer early-returns when a camera is primary:
     it deletes the selected objects, prunes empty groups and leaves the camera
     selected/active. Camera rows are `draggable` with `{ kind: 'camera' }`
     payloads; camera-only drop targets reorder `state.cameras` (one undo step,
     root drop appends, camera rows refuse group drops via
     `canDropListPayload`) and persistence follows `cameras[]` order.
     `tools/camera-outliner-check.mjs` (14 assertions) covers menu actions,
     camera-menu Make group, camera/group delete, deleting with camera primary,
     View activation/omission, drag reorder and undo.

276. **Every non-camera, non-light object can disable scene lighting.**
     Inspector row `#object-disable-lighting-row` (checkbox
     `#object-disable-lighting`, hidden for camera and light) writes
     `object.disableLighting` as one undo step (history digest includes it);
     `setDisableLighting(id, flag)` exposes the same transition. Retained
     WebGL2 draws it with the unlit program even in a lit scene; the CPU
     compositor skips `shadeCanvasPlane`, voxel/material CPU receives null
     lighting, graph preview lighting is disabled, and object cache keys include
     the flag. `scene-schema` normalizes/round-trips `disableLighting: true`
     only when set (legacy docs omit it), multi-world payloads preserve it, and
     `measure().objects[].disableLighting` reports it. Unlit objects still
     participate in depth/priority and cast planar shadows. Measured:
     `tools/object-lighting-check.mjs` (14 assertions) matches Editor colours
     `[120,148,184]` vs lit `[195,240,255]` in both WebGL2 and CPU exports, one
     undo step, camera row hidden, undo/redo, and project bundle reload.

277. **Modal transforms switch G/R/S mid-session, preserve the axis lock, and
     accept typed numeric values.** Pressing G/R/S while a modal is active calls
     `switchModalAction`, which changes `modal.action`, clears numeric input,
     resets rotation tracking, rebases the pointer baseline (and part
     `startUser` for grab), and re-applies at zero offset so the object does not
     jump. The active axis is untouched. Digit, decimal (`.`/`,`), minus and
     Backspace keys edit `modal.numericText` and update the live transform via a
     synthetic pointer event; pointer motion is ignored while numeric text is
     present (clearing it resumes pointer control), and toggling axis keys
     after typing re-evaluates the typed value. `modalTransform` interprets
     numeric Grab as world units along the locked axis or world X, Rotate as
     degrees about the locked/camera-forward axis, Scale as a scale factor
     (camera FOV divided by it); part modals use the same values in
     `partUserTransformForModal`. HUD shows the typed value and
     `measure().modal.numericText`. `tools/transform-modal-check.mjs` (19
     assertions) covers pure math, G X 10 Enter, G→R→90° exact matrix,
     G→S→2 exact Y scale, negative decimal with axis locked mid-entry, switching
     mid-drag resetting the preview, Escape cancel and camera G Y 15.


281. **Principled BSDF and shader-closure nodes expand to surface-lighting
     parameters in both evaluators.** The material graph catalogue adds nine
     shader closures (Principled BSDF with 15 sockets/14 editable controls,
     Diffuse/Glossy/Glass/Translucent/Transparent BSDF, Emission, Mix Shader,
     Add Shader), each emitting a `shader` socket wired into Material output
     Surface (Rete connections are socket-name agnostic; the Material output
     Surface port stays the existing `color` socket so old graphs keep
     working). `app/graph/evaluate.js` evaluates closures to a descriptor
     (`baseColor`, metallic, roughness, alpha, normal, emission/strength, ior,
     specular, coat/roughness, sheen/roughness/tint, transmission); the output
     node maps those fields and `shadeGraphColor` passes optional
     `specularLevel` into `engine/src/lighting.js` (`lightingFactorSpec`/
     `surfaceLightingSpec` in GLSL), with sheen as a view-rim term and
     transmission mapped to alpha `1 - 0.65*w`. Explicit wires on Material
     output Alpha/Emission/Roughness/Metallic/Normal override the closure;
     Offset stays independent. `app/graph/compile-glsl.js` mirrors the same
     descriptor mapping in GLSL (`specularFromIor`, emission strength applied
     after sRGB decode, coat-blended roughness, alpha-transmission) and adds
     eight accompanying utilities: Fresnel, Layer Weight, Geometry, Texture
     Coordinate, Mapping, Bump (UV finite-difference normal), Normal Map
     (generated tangent basis) and Blackbody. The Material Surface socket is
     active when a closure is connected; all new nodes are `materialOnly`, so
     the camera graph palette hides them. Shader nodes are excluded from
     grouping so composite definitions stay typed float/vector/color.
     Measured by `tools/shader-nodes-check.mjs` (31 assertions): new nodes in
     the material Add menu and hidden in the camera menu, Principled Surface
     template loads/renders (589,824 preview px), CPU/GPU 64×64 parity MAE
     Principled 0.0 / Mix Shader 0.30 / Glass 0.0 / combined utility graph 0.03
     with max channel delta ≤2; Fresnel 0.04→1.0, Layer Weight 0→1, Mapping
     scale/rotZ/location (4,2,0), Normal Map (0,0,1)→(1,0,0), Blackbody
     2000 K #ff890e → 9000 K #d2dfff. Screenshot
     `out/shader-nodes-check/principled-graph.png`.


282. **Project-loaded raster cutouts cast alpha shadows, and face-camera
     billboards use displayed corners for compositor rects.** Two related
     project-load bugs broke a face-camera PNG in Camera view. (a)
     `objectFromDocument` built a raster object's synthetic SVG and scene but
     never stored `base.raster` or `base.imageDecoder`; retained WebGL2 then
     rejected it with `raster-decoder` (orbit fell back CPU) and
     `buildSceneShadowContext` had no alpha mask, so the transparent PNG cast
     its full rectangular quad shadow. Raster load/create now keep the decoded
     `{width,height,data,hasAlpha}` buffer and decoder; `decodeRasterFile`
     records `hasAlpha` once at decode. `buildSceneShadowContext` passes
     `alphaTest` for raster casters to `engine/src/shadows.js`; the oracle
     accepts boolean or numeric 0..1 alpha coverage and, on soft lights,
     averages a five-tap cross (radius `radiusU/edgeSpanU`,
     `radiusV/edgeSpanV`) around the cone centre so silhouette penumbra stays
     smooth instead of binary/blocky. (b) `projectedObjectRect` used
     `objectWorldBounds(object)` (base matrix, camera-less) for flat objects,
     so a tilted face-camera billboard's `entryCropRect`/problem rect was its
     foreshortened unrotated projection; in the legacy fisheye/CPU Camera path
     the multi-entry blit clipped the rotated corners (and missed the bed
     overlap rect). It now uses `objectCorners(object, camera)`. Measured by
     `tools/raster-shadow-check.mjs` (11 assertions; retained-fisheye/shadow-hold extensions in invariant 283): project-loaded raster
     `glReason null` with no `raster-decoder`; asymmetric cutout floor luma
     44.0 under opaque quadrant vs 197.2 behind transparent quadrant; rotated
     billboard Camera view 96,061 red px / 112,239 projected (0.856) where the
     old rect gave 74,054 / 0.660; soft cutout gradient 2.45, 2.00, 2.00,
     0.57. On the operator's attached jail-cell project (never committed) the
     painting's lower corner is no longer clipped by the bed in Camera view
     and the bed/floor shadows follow the painted silhouette.
