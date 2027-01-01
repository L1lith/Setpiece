# Camera, grid, gizmo and face-camera invariants

Numbered invariants for camera framing, lenses, FOV, camera-view navigation, gizmo navigation, axis/grid overlays, camera selections, and face-camera billboards.

Original invariant numbers are preserved. Search by number, for example `rg "^103\\. " docs/invariants`.

30. **Framing is not a per-frame fit.** Re-fitting the camera to the page on
    every orbit step makes the artwork grow and shrink as the projected page
    area changes, and the fit's iterative correction can oscillate. Compute
    framing on load, resize, lens change and "Fit"; orbit and zoom at that fixed
    distance. A drag must not quietly become a dolly.

33. **The scene camera is an object, not the viewport.** Camera view is
    `inverse(camera.matrix)` plus the camera's own FOV and resolution; the
    viewport orbit camera must not leak into it. Moving the camera object while
    looking through it is expected to change the view.

34. **A guide line longer than the camera distance must be clipped, not
    discarded.** `strokeWorldLine` originally skipped a segment if either
    endpoint projected behind the near plane. Once the grid was extended to read
    as infinite, nearly every line had one endpoint behind the camera and the
    grid disappeared. Clip the segment to `z = near` in view space, then project.

36. **The world grid and its axes are fixed in world space.** Anchoring the
    three lattice planes to the view target made the planes translate with the
    camera. Expand the *range of generated lines* to cover the viewport, but
    never move the planes or change world grid spacing with the camera. The
    X/Y/Z axis guides also stay at the world origin: panning must move the view
    relative to the origin, not drag the origin along with the view.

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

260. **Camera-view navigation rotates the viewed camera on its origin and pans
     at content scale without touching Orbit view.** Left-drag in Camera view
     calls `rotateSceneCameraInPlace`, which decomposes the scene camera matrix
     and adds drag deltas to Euler yaw (`+dx*0.24°`, right turns right) and
     pitch (`+dy*0.22°`, down looks down, clamped ±89°) while keeping the eye
     position and roll fixed. The old `orbitSceneCamera` pivoted around
     `state.view.target`, so a 100×40 px drag moved the camera eye ~397 world
     units on an arbitrary pivot; the new path measures **0** position drift
     and exact pitch/yaw deltas in `camera-check`. Camera-view Shift/middle-drag
     (`panSceneCamera`) translates along the camera's own right/up basis.
     `buildCameraObjectCamera.worldPerPixel` and `cameraViewWorldPerPixel` now
     derive scale from `cameraReferenceDepth` (forward depth to the scene
     bounds centre, else the orbit target when genuinely in front, else scene
     radius) divided by the full camera-view region width/height, replacing the
     old `viewZOf(built, eye)` value clamped to 1 that moved a 100 px pan only
     0.09 units (now ~80 units on the probe view; ~22 units for the 45×20 px
     check drag). Camera-view pan/rotate edit only the scene camera and leave
     `state.view.target`/yaw/pitch/zoom untouched. Orbit view drag and
     Shift-drag still orbit/pan around the Orbit target with the scene camera
     untouched (guarded by `camera-check`, 199 assertions), and axis-gizmo
     clicks in Camera view still use the discrete scene-centre orbit unchanged.
