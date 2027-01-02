# Scene editor, outliner, camera tools and export

Scene-editor interaction details: mouse modes and extrusion, alignment and outliner, sidebar, camera fit/attachments/timeline, image export, face camera, modal snapping, undo, and the navigation gizmo.

## Mouse mode strip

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
chain. Grouping acts on the current `selectedIds` plus explicitly selected group
rows (`state.selectedGroups`); Ctrl/Cmd+G groups and Ctrl/Cmd+Shift+G ungroups.
Clicking a group row selects every visible
descendant, so G/R/S and alignment work on the whole group without a separate
transform model. Right-clicking a selected object or group row while two or
more objects/groups are selected shows **Make group**; selecting group rows and
choosing it wraps those groups as units under a new parent without flattening
their members. Right-clicking any group row always shows **Ungroup**,
regardless of the current selection, and promotes that group's direct objects
and child groups one level while removing the group. Hidden objects and hidden
group children stay in the list but
are excluded from rendering, page/selection outlines, framing and picking.
Group and per-item visibility are scene data, survive save/load and are one undo
step per toggle; `window.__scene3d.groupSelected()`, `ungroupSelected()`,
`setVisible(id, flag)`, `setGroupVisible(id, flag)` and `groups()` expose the
model for tests.

Camera rows in the outliner carry their own selection-aware context menu and
are draggable at the scene root. Right-clicking a non-active camera shows
**View** (make it active and enter Camera view) and **Make active** (make it
active without changing the current view mode); View disappears once that
camera is active. When other objects/groups are selected, the camera menu also
offers **Make group** (grouping the active object selection without clearing it)
and **Delete N objects**; Delete N objects also appears on group rows and works
with a camera inside the active selection, deleting only the selected objects
and keeping the camera selected. Cameras are scene-root records rather than
groupable artwork: dragging a camera row reorders the camera list (one undo
step) and dropping onto a group is refused. Camera reorder order persists in
`cameras[]`.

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

The sidebar header carries the scene name/meta and, only while
**Settings → Enable Multi-World Project** is on (default off), a **World**
selector with `+ World` and delete buttons for projects with independent
objects, groups, cameras, world environments and saved views. See
`docs/projects.md` for the multi-world document format and limitations.

The scene editor has a collapsed bottom workbench with Graph and Timeline
tabs. The Graph tab lazily mounts a Rete 2 editor from `app/graph/editor.jsx`,
bundled to `app/graph-editor.bundle.js` with `npm run build:graph`; the bundle
is committed so the editor still runs without a build step. Every scene object
owns its own **material graph** and every camera record owns its own **camera
graph** (`camera.graph`, persisted in `scene.json` under both `camera` and
`cameras[]`). Selecting an object or camera saves the previous graph to its
owner and loads the selected target graph; a new object starts with an inert
Material output graph and a new camera starts with an inert Camera output graph,
not a copy of the previous graph. The graph title and palette follow the owner:
camera graphs hide Material output and material-only surface inputs
(Position/Normal/Environment), offer **Camera image** (rendered frame colour +
alpha at UV) and **Camera output** (Image + Alpha), and their Templates menu
filters to camera effects (Film Grain, Color Grade, Invert). A camera graph is
active only when Camera output's Image input is connected. Its effect is applied
in the **Rendered camera viewport** as an FBO post-process inside the retained
WebGL2 backend (scene → texture → camera-graph shader → canvas, no canvas
readback; CPU/WebGPU/fisheye fall back to the `#camera-effect-view` overlay and
CPU evaluator) and to **camera still/animated exports**, while Editor-style
exports and orbit exports ignore it. The graph preview samples the captured
camera view (unprocessed scene, read back through a small scaled FBO only while
the Graph workbench is open), so camera effects preview in the graph panel too. Camera graph edits are saved on preview and before export/project
save; the graph editor itself remains a visual authoring tool (material and
camera graphs are data in the scene document, not runtime shaders). The
Timeline tab is a functional graph-over-time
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

The node library has 45 visible material entries (24 in the camera graph
palette) in Input/Pattern/Math/Color/Vector/Shader/Output groups: texture
coordinates, surface position, surface normal, geometry, texture coordinate,
fresnel, layer weight, camera image, time, value, constant color, object
property, Perlin noise, Voronoi, checker, linear gradient, math, map range, mix
value, vector math, color ramp, mix color, brightness/contrast, hue/saturation,
invert, blackbody, combine vector, split vector, vector to color, mapping,
bump, normal map, Voronoi edges, Principled BSDF, Diffuse BSDF, Glossy BSDF,
Glass BSDF, Translucent BSDF, Transparent BSDF, Emission, Mix Shader, Add
Shader, material output and camera output. The shader and accompanying utility
nodes are material-only, so the camera graph Add menu hides them; the legacy
wave/water kinds remain hidden for old documents. The CPU/GPU evaluator follows connections
from the target's output node (Material output for objects, Camera output for
cameras), so previews reflect the graph rather than a fixed starter chain. Perlin noise has labeled Scale,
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
exposes X/Y float outputs for wiring into scalar inputs. Color controls open the
shared bespoke picker (HSV/HSL planes and hue slider, RGB channel sliders, hex
entry, presets and eyedropper); the hex value is always visible in the node. The
picker is positioned beside the node being edited and closes on an outside
pointerdown or Escape.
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
are Principled Surface, Toon Gradient, Procedural Cloud Field, Checker Foam and
Lava Flow. Principled Surface combines Mapping, Perlin noise, a Color ramp,
Geometry normal, Bump, Fresnel and Principled BSDF so the full shader-node set
can be inspected and edited; fitting the graph uses the rendered node heights
so the tall Principled BSDF node stays inside the workbench panel.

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
- **Relative to** is `Selection`, `First selected`, `Last selected`, or
  `Origin`. Selection uses the union of all selected world bounds; First
  selected uses the first ordered selection item as the fixed anchor; Last
  selected uses the primary/last-selected object's bounds and leaves it fixed;
  Origin uses `0` for the chosen edge/center.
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

### Light objects

The scene header's **+ Light** button adds a selected Spot light object aimed at
the scene from between the camera and the scene centre. Lights are regular
outliner objects (`LIGHT`) with an inspector for Type (Point/Spot/Directional),
Color, Brightness, Opacity (0-100%), Range, Cone/penumbra, Softness (shadow edge 0-100%), Quality (inherit/low/medium/high/ultra), Shadows only (`shadowOnly`) and Enabled; their Rotation follows the
camera's local +Z convention, so Rotation inputs and the R modal turn the beam.
The editor overlay draws a bulb marker, arrow and spot cone, and viewport
clicking selects the light. Timeline clips targeting a light expose Position,
Rotation, Color and Brightness tracks (hex colour interpolation and a colour
picker in the timeline panel); inspector edits during preview write keys at the
playhead. `window.__scene3d.addLight/updateLight/removeLight/lightObjects/
lightingFrame` provide scripted setup. See `docs/lighting-materials.md` for the
rendering and animation pipeline details.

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
- Camera-view navigation: left-drag rotates the camera object in place around
  its own origin (eye position fixed, right turns right, down pitches down,
  ±89° pitch clamp, roll preserved, 0.24°/px yaw and 0.22°/px pitch matching
  Orbit view sensitivity). Shift-drag or middle-drag pans in the camera's own
  view plane, with world-per-pixel derived from the forward depth to the scene
  bounds centre (fallback: orbit target when meaningfully in front, else scene
  radius) and the full camera-view region width/height, so panning tracks
  content at any resolution/quality. Camera-view pan and rotate edit only the
  scene camera and leave the Orbit view's target/yaw/pitch/zoom untouched.
  Orbit view drag still orbits around its target and Shift-drag pans that
  target exactly as before; axis-gizmo clicks in Camera view still choose an
  axis view by orbiting around the scene centre. Wheel in Camera view remains
  a dolly, Shift-wheel translates along the view axis.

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
  animated format reveals Motion (Play simulation, Day/night cycle · Ns loop, a
  camera clip or an object clip), Range seconds and FPS. The day/night motion
  defaults to the scene's cycle length (a clean loop over one 24 h cycle) and
  works even when the live auto-cycle checkbox is off or frozen. A Camera-source
  export preselects the active camera's selected/bound camera clip and its
  duration; changing the source switches to that source's preferred motion,
  while a manually chosen motion is preserved on reopen.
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
clip/mask/filter documents, no intersecting non-parallel planes, no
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

Rendered-style exports with a shader pack enabled render through the pack
(including its deferred/composite/final passes) instead of the retained lit
fallback. Static frames use the scene's current day/night `time`; paused or
frozen scenes hold their authored time, while an auto-cycle animated export maps
exported seconds onto `24000 / cycleSeconds` ticks per second from the current
time (the settings are snapshotted so the editor's live cycle cannot drift
frame times). The dedicated `Day/night cycle` motion loops a full 24 h day from
the current `dayNight.time` at `24000 / cycleSeconds` ticks per second, forces
the loop even if auto-cycle is off/frozen, and reports `dayNight` fields
`animated`, `loop`, `loopSeconds` and `cleanLoop` (true when the range spans a
whole cycle; frames cover `[0, duration)` so the wrap lands on frame 0). The
viewport's live auto-cycle is wall-clock anchored, so a 6 s cycle stays 6 s and
wraps seamlessly regardless of frame cost. Fisheye exports follow the viewport's pack-per-cube-face path on
WebGL2 (six 90-degree pack renders composited through the lens inverse), and
fisheye textured-quad/voxel scenes without a pack use the retained path too
(warp 0 through the equivalent perspective pass; higher warps through the
cube map), with the CPU compositor kept for baked or otherwise unsupported
scenes.
CPU-composited exports still receive the day/night sun when a pack is enabled
so their voxels are not ambient-only flat. Export results report `shaderPack`,
`shaderPackError` and `dayNightTime` (plus `dayNight.startTime/endTime/
autoCycle` for animations).

The same path is exposed as `window.__scene3d.exportImage({ source, width,
height, format, background, quality, motion, rangeStart, rangeEnd, fps, input,
onProgress })`, returning the encoded data URL and byte size (plus `blob` on
the internal result). `tools/shot.mjs` drives it with `--export-open`,
`--export-source`, `--export-size`, `--export-format`, `--export-quality`,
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

## Disable lighting

Every non-camera, non-light object has a **Disable lighting** checkbox in the
inspector (`object.disableLighting`, default false, hidden for the camera and
light objects). When on, the object renders with its editor colours: the
retained WebGL2 renderer draws it through the unlit program even while the rest
of the scene is lit, and the CPU compositor skips `shadeCanvasPlane` (and the
material/voxel lighting inputs). The flag is a single undo step, persists in
`scene.json` as `disableLighting: true`, survives project bundles/multi-world
payloads, and is exposed through `setDisableLighting(id, flag)` and
`measure().objects[].disableLighting`. Unlit objects still participate in
depth/priority and cast planar shadows.

## Object size units

The inspector's transform size row shows absolute **world units** by default:
the three inputs are the object's native dimensions multiplied by its matrix
scale, so a 400 × 20 × 400 cube reports Size 400 / 20 / 400 rather than
Scale 1 / 1 / 1. A compact icon button beside the `Size` label toggles between
absolute world units (ruler icon) and relative scale (pressed resize-arrow icon);
both edit the same underlying matrix scale and record one undo step per change.

- World units: cube and voxel objects use `object.size` [width, height, depth];
  extrusions use [width, height, `object.depth`]; planar SVG, raster and shape
  objects use their native width × height with a 1-unit base Z; selected SVG
  parts use their rest bounds multiplied by the object matrix scale. Editing a
  world value converts to `scale = world / native` (clamped to 0.001), so
  rendered world bounds change by exactly the entered dimension.
- Relative scale: shows the matrix scale multipliers (the old behavior) with
  0.01 steps. Switching units never resizes the object; values convert in both
  directions (`400` world ↔ `1` scale for a 400-unit native cube).
- The row label follows the mode (`Size` or `Scale`), input steps/tooltips
  switch between world dimensions and relative factors, and the icon toggle is
  hidden along with the Size row for the camera and light objects. The toggle's
  tooltip/aria-label name the current mode and next action
  (`#size-units-toggle`, `aria-pressed` true in relative scale).
- The units choice is a UI preference stored in `localStorage`
  (`setpiece.sizeUnits`); it defaults to `world` when unset.
- Pinned object inspector cards clone the size row and its toggle icon.
  Clicking either toggle converts the pinned card's fields; editing a pinned
  world/scale value writes the same matrix scale.
- Timeline previews show the sampled object scale converted to the active
  units; editing Size while previewing writes the relative scale key at the
  playhead (scale tracks remain multipliers, matching existing animation data).
- API: `window.__scene3d.sizeUnits()` returns `'world' | 'scale'`;
  `setSizeUnits('world' | 'scale')` switches the mode and updates the UI.
- `tools/size-units-check.mjs` (29 assertions) covers defaults, cube/shape/
  extrusion/part conversions, world bounds, undo, timeline preview key edits,
  pinned cards, unit persistence and hidden rows; screenshots are
  `out/size-units-check/size-world.png`, `size-relative.png` and `size-part.png`.

## Color picker

Every editor colour field uses one bespoke shared picker (`app/color-picker.js`)
instead of the browser's native `<input type="color">` dialog. Surfaces:
light inspector color, extrusion Side color, world ambient colour and world
light cards, timeline Color values, Voxel Studio palette/terrain colour params,
and graph editor node color controls. Each original input remains a hidden
`type="color"` element (`.sp-color-source`) so ids, `.value` assignment,
`input`/`change` events and terrain-plugin control type checks keep working;
the visible `.sp-color-field` wrapper draws one of three triggers that fit the
surrounding layout: `bar` (full-width swatch chip + live hex label for side
color, timeline, world light cards), `swatch` (chip fills the cell beside the
light inspector's linked hex input) and `compact` (30×24 world ambient, 36×24
terrain params, 34×28 voxel palette). A MutationObserver auto-enhances
dynamically inserted inputs (world light cards, terrain plugin params, voxel
rows). Programmatic input `.value` updates and `hidden`/`disabled` attribute
changes mirror onto the trigger.

The single `.sp-color-picker` popover (reused by the graph bundle through
`globalThis.__setpieceColorPickerApi`) has HSV and HSL modes (2D
saturation/value or saturation/lightness field with keyboard arrow support, hue
slider, H/S/V or H/S/L numeric fields), RGB mode (three gradient channel
sliders + numeric fields), a live preview swatch, editable hex field, ten preset
swatches, and an eyedropper button. The eyedropper uses `window.EyeDropper`
when available, ignores AbortError, and otherwise hides the popover for a
crosshair click that samples canvas pixels or DOM backgrounds and reopens with
the picked colour. Picker drags emit `input` continuously and `change` on
release/preset/eyedropper; Escape, outside pointerdown and mode switches
reposition or close it. The active mode persists in
`localStorage.setItem('setpiece.colorPickerMode')` and the popover positions
below the trigger or beside a graph node inside the viewport. The inspector's
outside-pointerdown dismiss rule ignores `.sp-color-picker`/`.sp-color-field`
so editing a color never closes the inspector panel. `tools/color-picker-check.mjs`
(28 assertions) covers conversions, all surfaces, modes, eyedropper/fallback,
mode persistence and dynamic enhancement; screenshots live under
`out/color-picker-check/`.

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

## Modal transform switching and numeric entry

While a `G` move, `R` rotate or `S` scale modal is active, pressing another
`G`/`R`/`S` hotkey switches the active transform type and preserves the current
X/Y/Z axis lock. The pointer baseline rebases so the object does not jump; the
new operation starts from the modal's original start pose (switching out of a
dragged grab resets the preview to that pose) and rotation tracking is reset.
Typing digits, `.`/`,`, `-` or Backspace enters an exact numeric value (shown
in the modal HUD): Grab treats the number as world units along the locked axis
(or world X without an axis lock), Rotate as degrees, and Scale as a scale
factor (uniform or along the locked axis; camera Scale divides FOV). Numeric
input takes precedence over pointer movement until Backspace clears it; axis
keys can still be toggled after typing (for example `G`, `-2.5`, `X` commits
-2.5 on X). Enter confirms, Escape cancels, and part/camera/object modals all
share the same `modalTransform` / part-local math. `tools/transform-modal-check.mjs`
covers switching, axis preservation, numeric offsets/rotation/scale, camera
moves and Escape.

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

### Circular rotation

While an `R` modal is active, pointer motion circling the projected pivot
accumulates the unwrapped signed angular delta, so repeated turns continue past
+/-180° and beyond complete rotations instead of reversing when horizontal
movement changes direction; straight radial drags keep the legacy horizontal
drag. The pivot is the object origin (or selection bounds centre for multiple
objects) and tracked coordinates are canvas CSS pixels, independent of the
adaptive preview render buffer: a 0.35-quality legacy/CPU preview frame scales
its camera and buffer mid-drag and used to rescale every later sample. Camera
rotation while looking through that camera uses the forward-axis screen centre
as its pivot because the eye cannot project into its own view.
`tools/rotation-check.mjs` guards CPU-fallback, retained WebGL2, panel-crossing
and camera-view orbits with real preview frames between steps; part and
Z-locked object keyframes preserve complete turns.

## Camera drag budget and retained shadow lightmaps

For scenes the retained WebGL2 renderer can represent (flat SVG/raster/shape
planes, cubes/extrusions with map materials, voxels, flat material-graph shape
quads, and opaque non-parallel/intersecting planar quads), camera orbit, pan
and scene-camera drags run entirely on the GPU with no per-frame CPU raster or
shading. Opaque planar quads write depth so intersecting planes resolve in the
shared depth buffer; transparent pairs and unsupported material/part receivers
still fall back to the exact CPU compositor. Under lighting, shadow visibility
is baked per receiver plane into a 128 px RGBA lightmap (up to four lights per
texture, second texture for lights 5-8) using the same analytic soft-shadow
oracle as the CPU path and cached across camera moves; receiver quads are
tessellated adaptively (8-32 segments, roughly one step per 10 world units) so
vertex-lit point/spot falloff matches per-pixel CPU shading. On the attached
jail-cell project (not committed) with its large cutout PNG, Camera view used
to fall back to the legacy CPU fisheye compositor (458 ms frame, composite
398 ms); it now stays on retained WebGL2 with no fallback (7 draws at fisheye
warp 0 via the equivalent perspective pass, 0.2-0.4 ms backend frames; 6
shadow lightmaps bake once in ~266 ms with the compact alpha mask, and a
pending raster/material refresh retains the previous GPU frame instead of
falling through to a 350-770 ms CPU frame). A camera-facing billboard changes
its shadow-caster corners every camera move: without deferral, orbit/camera
drags rebaked all six receiver lightmaps per frame (camera drag median 300 ms
with 121 bakes across 20 moves; orbit drag 206 ms with 247 bakes). Shadow
rebakes now hold during drags/modals/playback and settle 80 ms after motion:
orbit drag median 16.7 ms / avg 15.8 ms with bakes unchanged during the drag
and one settled rebake after release (camera drag on SwiftShader fill is
median 30 ms / avg 48 ms, backend 0.2 ms; software budgets in
`raster-shadow-check` and `camera-perf-check` cover SwiftShader, while hardware
GPUs hold the strict 60 FPS budgets). The grid-VAO fix (invariant 280) means
all walls now actually draw; on SwiftShader that raises software fill time to
~17-22 ms median orbit frames (avg 26-32 ms, backend 6 ms) and ~44-56 ms
camera-view drags, while hardware GPUs hold the strict 60 FPS budgets enforced
by `tools/camera-perf-check.mjs` (the software fallback gets wider documented
budgets because SwiftShader is an accepted CI exception). The
drag-quality governor treats the ~16.7 ms 60 Hz vsync interval as normal (only
intervals >20 ms count as missed frames), so retained and light CPU previews
no longer step down quality on every drag because of vsync latency. Camera
graphs run inside the same retained backend FBO pass and composite the cached
workspace background behind the scene (HDRI-visible frames keep the overlay
fallback): on the synthetic check a camera-invert graph stays in-backend with
`previewActive: false` and no fallback, taking SwiftShader avg 54-60 ms /
backend max 0.7-1.5 ms after all walls render (strict hardware average <=36
ms), instead of the earlier canvas-readback overlay (~700 ms/frame).
Shadow softness uses the shared anisotropic cone-ellipse oracle (invariant
269), so the bed-side grazing shadow stays soft rather than collapsing to a
hard black stripe. Hidden graph previews are not refreshed on camera moves.
`tools/camera-perf-check.mjs` asserts the retained path, lightmap reuse,
multi-grid wall visibility, drag budgets, camera-effect drag and softness
invalidation on a synthetic jail-like scene.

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

## Demo gallery

`/demos/` is a static gallery of bundled scene projects: **Slice** and **Neon
Runner** (playable `?demo=<id>&play=1`), **Solar Orrery** (looping SVG parts),
**Voxel Harbor** (voxel diorama with a looping boat), **Form & Material**
(extruded emblems on material pedestals) and **Fisheye Arcade** (fisheye camera
and material blocks). `demos/catalog.js` carries each demo's id, title, badge,
description, tags, accent, 1200×750 WebP thumbnail (`demos/thumbs/<id>.webp`),
single-click launch/editor URLs and source file list; each demo lives in
`demos/<id>/scene.json` with its SVG assets under `assets/`.

`demos/index.html` + `demos/demos.js` render the searchable category rows (All,
Playable, 3D, Voxel, Animation), responsive cards with Play/Launch and Source
buttons, and a source modal with file tabs, syntax highlighting, line numbers,
Copy/Raw actions, `?source=<id>&file=<path>` deep links and Open editor/Launch
links. The root `index.html` navigation and footer link to `/demos/`, with
mobile nav sizing adjusted to fit the extra item. `tools/serve.mjs` serves WebP
and maps `/demos` to `/demos/index.html`; `tools/build-pages.mjs` already
includes `demos` in `SITE_DIRS` so GitHub Pages deploys the scenes and
thumbnails. `tools/build-demo-projects.mjs` rebuilds the scene JSON/SVG assets,
`tools/build-demo-thumbnails.mjs` recaptures the WebP previews with the real
scene editor, and `tools/demos-check.mjs` (86 assertions) checks the catalog,
files, Pages artifact, filters, source modal/deep links and every launch URL
including Play simulation runs.


Face-camera billboard crop rects in the legacy camera compositor now come from
the displayed corners (`objectCorners(object, camera)`), not the unrotated
world AABB. A tilted billboard in Camera view was clipped to its foreshortened
base projection; raster cutout shadows also sample the decoded PNG alpha mask
instead of casting the full quad.
