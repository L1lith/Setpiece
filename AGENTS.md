# AGENTS.md

Renderer for Inkscape SVG documents, measured against Inkscape itself, working
toward realtime display and later 3D placement of the same artwork.

Basis: [ProGPU](https://github.com/wieslawsoltes/ProGPU) is the algorithmic
reference (`vendor/ProGPU-main`). It has **no SVG document renderer** — only
path-data parsing plus a GPU substrate. Its reusable part is the compute
rasterizer: `src/ProGPU.Backend/Shaders/PathRasterizer.wgsl` (analytic winding +
supersampled coverage) with `PathRecord`/`Segment` storage buffers and an atlas
sampled by integer offset. Everything above that is ours.

## Layout

```
engine/src/            shared core, plain ESM, zero dependencies
  xml.js               tolerant reader: DOCTYPE entities, prefixed names, CDATA
  css.js               declarations, selectors, specificity, cascade plan
  style.js             property model, inheritance, numeric resolution
  units.js             Length parsing, em/ex/%/mm resolution
  matrix.js            affine [a,b,c,d,e,f]
  path.js              path grammar; arcs -> cubics (Cairo-compatible)
  shapes.js            rect/circle/ellipse/polyline/line geometry
  colors.js            named/hex/rgb/hsl/icc-color, paint references
  paint.js             gradients, patterns; tile-local frames for tiles
  stroke.js            flatten, dash, cap/join outlines
  document.js          SVG -> resolved render tree (viewBox, use, switch)
  parts.js             addressable parts: local transforms, deltas, verify
  mat4.js              4x4 matrices, column-major, view space +Z forward
  camera.js            ortho / perspective / fisheye as project + ray pairs
  project.js           object -> screen: chord refinement, near clip, lines
  frame.js             browser-safe per-frame loop (parts -> compile -> raster)
  pick.js              screen -> part picking and projected selection bounds
  compile.js           render tree -> flat display list
  raster/cpu.js        reference rasterizer (AET scanline, analytic coverage)
  png.js / png-decode.js
backends/webgpu/       NOT WRITTEN YET (target: port PathRasterizer.wgsl)
app/                   2D viewer (index.html + viewer.js), part editor
                       (3d.html + viewer3d.js), scene editor
                       (scene.html + scene3d.js), and Rete graph source
                       (graph/editor.jsx + built graph-editor.bundle.js)
corpus/                test documents, see below
tools/                 render, batch, parity, compare, isolate, sheet, shot, serve,
                       parts (list/verify/check), 3d (camera views +
                       self-test), image (embedded-PNG decode hook), inkscape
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
npm run serve                                 # port 4173; frees it, then opens the scene editor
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
    Shift-click multi-selection is the answer until a scene document owns
    explicit groups — and the selected parts must rotate about the union centre,
    not each about its own centre, or the shackle and body visibly separate.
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
    into a detached canvas. A 3840x2160 orbit PNG of the logo takes under a
    second this way.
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
    `orthoHeight`; fisheye binary-searches warp because its FOV is fixed.
62. **Blank fit distance means no translation.** Without a distance, Fit leaves
    the camera matrix untouched and Aim only rotates in place. An explicit
    distance is measured from the selection centre along the existing ray;
    silently re-placing the camera on every default fit would surprise users.
    Aim also re-centers the projected selection bounds with `rayFromScreen`, so
    an asymmetric 3D group does not sit low or left of frame.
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
Objects are rendered independently with `renderFrame` and composited far-to-near
by their centre depth; this keeps each object's internal layer/pattern context
intact, but there is no inter-object z-buffer yet. Objects that use clip, mask
or filter layers are baked once through the 2D pipeline at 1280 px and then
projected as a texture: 3D compilation still drops those layer effects, and
baking is what keeps Skulltula identical to the 2D viewer instead of showing
its unclipped construction rings.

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
always-visible Lens panel show the strength slider; the Lens target follows
Orbit/Camera. Switching lens type re-frames once.

The scene editor has a collapsed bottom workbench with Graph and Timeline
tabs. The Graph tab lazily mounts a Rete 2 editor from `app/graph/editor.jsx`,
bundled to `app/graph-editor.bundle.js` with `npm run build:graph`; the bundle
is committed so the editor still runs without a build step. Every scene object
owns its own material graph. Selecting an object saves the previous graph to its
owner and loads the selected object graph; a new object starts with its own
inert graph (only a Material output node), not a copy of the previous graph.
Graphs are not exported yet. Timeline is currently an empty shell. The graph
header has a Fullscreen button; it expands the workbench to the viewport,
becomes Exit fullscreen, hides the dock tabs and grows the material preview from
64 to 128 px while leaving the top toolbar accessible. Escape exits fullscreen without closing the graph. Double-click
zoom is disabled in the graph area; wheel zoom and right-button drag-to-pan
remain. A Rendered/Editor toolbar toggle uses `object.materialScene` for
primitive shapes and an alpha-bounds tint for vector/raster objects, then
applies a soft radial light pass to every rendered object. Opening the graph or
entering Rendered mode does not apply the starter graph. Graph nodes are
selected by clicking them; the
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
On startup the scene adds a cube, selects it, mounts the graph editor and applies the Cartoon Water Simulator template in Rendered mode; this is the repeatable browser smoke test. The Graph header also opens a Templates menu; choosing a template replaces the
selected object graph and loads a fitted view in the existing graph panel; it
does not enter fullscreen. Cartoon Water Simulator is a 27-node primitive graph
(UV/Time, split/combine vector, flow math, two Voronoi-edge masks and a
water/foam/vein color mix) using the reference colors and defaults (water
#0093ff, light foam #ffffff, dark foam #00368c). The edge masks warp their UVs
with noise and carry the time component from the combined vector, which gives
the squiggly moving foam borders rather than smooth circular cells. Foam and
vein nodes have independent phase, warp, motion-speed and drift controls, so
their outlines move and warp independently. `Foam resolution` (128-1024, default 256) controls the graph texture
resolution, while `Foam scale` controls cell frequency. The inspector
exposes `Wave scale`, `Wave speed`, `Wave height`, `Foam speed`, `Foam scale`, `Foam
resolution` and `Water opacity`. Wave UVs are multiplied by the object X/Y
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
Other cube faces use the same solid water color. For speed, the mesh is one
WebGL2 draw call restricted to its screen bounds, color/alpha textures pass
from the graph canvas without readback, cube sides and static objects are
cached until camera or material changes, water updates render at 0.5, and
camera dragging/zooming drops to 0.35. The graph preview updates at 20 Hz while the surface shader
animates continuously. An FPS meter sits above the axis gizmo; Settings toggles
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
back to the CPU evaluator. Animation is capped at ~10 Hz so the still-CPU 3D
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

- Shift/Ctrl/Cmd click an object row or an object in the viewport adds/removes it
  from the selection. `state.selected` is the **primary/last selected** object;
  `state.selectedIds` is the full ordered selection. The inspector edits the
  primary object, while outlines are drawn for every selected object.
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

The two edge-flush buttons require a moving set plus an anchor; with Relative
to set to Last selected or Selection the primary object is the anchor and is
left fixed. Origin makes the anchor a zero-size box at zero. Their tooltips
name the edge pair, e.g. "Align left edges to right edge of anchor".

Alignment is one undo step per command. Distributing and aligning use bounding
boxes captured before any object is moved; recomputing a union after each move
would make the group chase itself. Multi-object G/R/S uses the selection
bounds centre as the shared pivot, with every object composed from its own
start matrix.

## Camera fit to selection

The camera inspector has a **Fit selection** block. To use it while keeping an
object selection, select the objects first and Shift/Ctrl-click **Camera**; the
camera becomes the inspector target while `selectedIds` stays populated. A
normal Camera click clears the object selection.

- **Distance:** blank keeps the camera where it is. A positive value is world
  distance from the selection centre. In Fit mode the eye moves along the
  existing forward axis so the centre sits at that distance; in Aim mode it
  moves along the existing eye-to-centre ray.
- **Margin:** percent of the view reserved on each side, 0–45. Zero means the
  selection touches the frame edge.
- **Fit:** changes only what is necessary to put the selected AABBs in view.
  Camera rotation and, unless a distance is entered, camera position are
  unchanged. Perspective adjusts FOV, orthographic adjusts `orthoHeight`, and
  fisheye adjusts warp by binary search.
- **Aim & fit:** first points the camera at the selection centre, then centers
  the projected selection bounds and performs the same fit. With distance
  blank it rotates in place.

Objects with any AABB corner behind the near plane, or requiring more than the
170 degree perspective maximum, are ignored. The Fit hint reports
`N of M fitted`. The operation uses the camera object's own resolution aspect,
not the viewport, and records one undo step. `window.__scene3d.fitCameraToSelection({
aim, distance, margin })` exposes the same operation.

## Image export

The toolbar **Export** button opens a modal image exporter. It renders the
scene directly at the requested pixel size; it never resizes or reads pixels
back from the viewport.

- **Camera:** `Orbit view` uses the current orbit target/yaw/pitch/zoom/lens;
  `Scene camera` uses the camera object's matrix, lens, FOV and resolution
  aspect at the chosen output size.
- **Size:** arbitrary width and height, each 1–8192 px. Changing source resets
  the fields to the viewport or camera resolution; both remain editable.
- **Format:** PNG (lossless), JPEG (compressed), WebP (compressed). JPEG and
  WebP show a 1–100 quality slider; PNG hides it.
- **Background:** Transparent, Viewport gradient, White or Black. PNG and WebP
  preserve alpha. JPEG has no alpha, so Transparent becomes White and the
  option is disabled.
- **Output:** one download named `scene-<source>-<width>x<height>.<ext>`.

The export path builds a fresh camera for the output dimensions and allocates a
fresh RGBA canvas per object, composites in the same depth/render-priority order
as the viewport, then encodes the result. Editor-only overlays are omitted:
grid, axes, page outlines, camera icon, selection boxes, transform constraints,
the axis gizmo and the export dialog itself. Orbit export is therefore a clean
render from the current orbit camera, not a screenshot of the editor.

The same path is exposed as `window.__scene3d.exportImage({ source, width,
height, format, background, quality })`, returning the encoded data URL and
byte size. `tools/shot.mjs` drives it with `--export-open`, `--export-source`,
`--export-size`, `--export-format`, `--export-quality`,
`--export-background` and `--export-file`.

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
is capped at 4096 px. The natural aspect ratio is preserved. Images are placed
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

## Testing protocol

Probes first, corpus second, artwork last. A tiny file that isolates one
construct is worth more than a full illustration, because the measured number is
interpretable.

- `corpus/probe/` — clip with transform, clip via style, clip-rule evenodd,
  `clipPathUnits`, user-space gradients with `rotate`/`translate`,
  `s1-stroke-closed-edge` (closed-subpath stroke ring), `i1-image-embedded`
  (data-URI raster, premultiplied sampling, both aspect-fit modes).
- `corpus/gradients/` — linear/radial/focal/reflect/href-chain/gradientTransform.
- `corpus/pattern/` — clip on the parent group over a blurred shape, clip on the
  shape itself, and `p3-href-transform` (stock-pattern href, rotated
  `patternTransform`, tile inside a scaled group).
- `corpus/parts/` — nested groups and labelled elements, one document whose
  parts are moved independently (`tools/parts.mjs --check` uses it).
- `out/test-images/` — PNG, JPEG and WebP fixtures for the drop/import tests.
- Alignment probes use three copies of a known-size logo at different X/Y/Z
  offsets; verify X/Y/Z align, centres/spacing distribution, overlap packing and
  undo. `tools/shot.mjs` exposes `--select-many`, `--object-position`,
  `--object-align`, `--object-anchor`, `--object-distribute`,
  `--object-rearrange` and `--object-overlap`.
- Export checks: PNG alpha at a corner, JPEG MIME/extension, WebP MIME,
  arbitrary odd sizes, both camera sources, and 4K dimensions. `export-file`
  writes the decoded data URL so the result can be inspected directly.
- Camera-fit checks: blank distance leaves the matrix unchanged in Fit and
  leaves the eye unchanged in Aim; explicit distance places the eye at that
  distance from selection centre; margin=0 is tight and margin>0 leaves the
  expected percentage; undo restores camera and object selection.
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
- `corpus/3d/` — a plane with a user-space gradient ramp, a straight edge and a
  circle: the closed-form facts the 3D checks are built on; `grid-plane.svg`
  is a straight-line grid used to make fisheye curvature and the 0% -> 100%
  transition visible.
- `corpus/blend/` — synthetic `mix-blend-mode: luminosity`.
- `corpus/inkcape/` — 12 authentic Inkscape documents (tiger, stars, markers,
  filters, blend modes, mesh gradients, text-on-path, flowsample...).
- `corpus/user/` — real artwork; treat as an acceptance test.

Metric: SSIM, MAE, and `% pixels with max channel delta > 48`. Report all three;
SSIM alone hides structured error.

## Environment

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
- Browser-safe modules must not touch `process` unguarded. `cpu.js` gates its
  trace flag on `typeof process !== 'undefined'`.
- `/tmp` is no-exec; keep executables and scripts under the workspace.

## Roadmap for the 3D goals

The engine is meant to end up as a 3D editor's renderer and as a runtime for
scenes shipped inside games. That shapes what comes next, in this order:

1. **Scene document.** A serialisable scene (nodes with ids, 4x4s, geometry
   refs, materials, cameras, render order) so an editor can open, mutate and
   save, and a game can load without an SVG parser. The scene editor now has an
   in-memory object/camera model, but it is app-local: there is no save/load
   format yet, and undo is absent.
2. **Depth.** Per-plane painter ordering is in (`planeDepth` + stable sort at
   each layer level), which fixes parts behind other parts without breaking a
   flat artwork at an angle. Intersecting planes still need a z channel or
   per-triangle sorting; that is what a GPU backend wants anyway.
3. **3D clips, masks and filters.** Route clip geometry through the same
   projector (it is one more object-space path) instead of refusing it.
4. **Materials and shaders.** Paint kinds today are solid/gradient/pattern/image.
   A material is a WGSL module plus uniforms and samplers, resolved per part,
   with the CPU path keeping a deterministic fallback so tests still mean
   something.
5. **Camera as data.** `createCamera` takes a spec already; promote it to a scene
   object the editor can animate, and keep every lens in the project/ray pair
   contract so a new lens is not a new pipeline.
6. **Atlas + WebGPU.** Coverage cached by (path, scale, orientation) and a
   compute rasteriser ported from `PathRasterizer.wgsl`, both only worth doing
   once the GPU backend exists to spend the win: the CPU reference is already
   1.9 s on the artwork and ~45 ms on a 357 px camera view, dominated by raster.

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
   diagnostic there. The scene editor now decodes dropped raster files itself
   and passes a `decodeImage` hook; the plain 2D browser viewer still passes no
   hook, so `<image>` paints nothing there even though patterns do.
7. Mesh gradients (`inkscape:meshgradient`).
8. WebGPU backend.
9. `circle43` paints far fewer pixels than its geometry implies; needs checking
   with a lowered attribution threshold first.
10. Export is capped at 8192 px per side and renders in one pass; a tiled
    implementation is only needed if scenes grow beyond that memory budget.
10. Scene objects are composited as independent rasters in centre-depth order.
    Intersecting objects and parts interleaving across object boundaries need a
    z-buffer or per-object depth sorting; the part editor's per-plane sort does
    not apply across objects.
11. Direct world-axis scaling of a rotated object can introduce shear. The
    matrix is correct, but the numeric inspector decomposes TRS and therefore
    shows the closest rotation/scale.
12. The scene editor has no undo stack, no save/load and no object duplication.
13. Fisheye strength spans rectilinear and full sphere. The lens has a fixed
    60 degree perspective baseline, `warp` 0 is that rectilinear view, and
    `warp` 1 is a 360 degree equidistant fisheye. Intermediate settings
    interpolate the rim angle and the radial curve. Do not expose a FOV control
    for this lens: it would fight the strength slider for the same endpoint.
14. Objects with clip/mask/filter effects are baked at fixed texture resolution
    in the scene editor. Native 3D clip/mask/filter execution, or a higher
    re-bake on demand, is still missing.
15. A 360 lens composites objects by absolute plane distance; there is still no
    per-pixel z-buffer, so planes that wrap through the rim can overlap in the
    wrong order. A rear plane directly behind the camera also compresses its
    details into the outer annulus, as the projection requires.
16. A plane whose extent contains the exact backward direction crosses the 360
    pole, where every azimuth maps to the rim. Such a fill can self-intersect
    or render empty; off-axis objects behind the camera render correctly. Pole
    seam handling is still missing.

## Conventions

- Plain ESM, no build step, no runtime dependencies. Plain JS over TypeScript.
- Functional style; state is passed, not classed.
- Comments explain *why*, and record the measurement that justified a choice.
  Magic numbers without provenance are not acceptable here.
- Prefer a probe plus a number over a plausible fix. Two "obvious" fixes in this
  project were no-ops that looked correct in source.
