# Project documents and storage

`scene.json`, manifest-referenced assets, local directory/OPFS/IndexedDB storage, portable ZIP bundles and HTTP loading.

## Project documents and storage

`Project > Save` writes a `scene.json` plus an `assets/` directory. The scene
document contains the scene name, outliner groups, per-object visibility and
group membership, the camera, objects, transforms, opacity, render priority,
face-camera flags, per-object `disableLighting`, primitive configuration and material graphs. Parsed SVG
docs, render trees, baked textures, material previews, render caches, selection
and the undo stack are derived and rebuilt on load. Raster objects also keep
their decoded pixel buffer and `imageDecoder` mapping after load: without the
decoder retained WebGL2 rejected the object with `raster-decoder`, and the
shadow oracle had no alpha mask for cutout artwork. Retained WebGL2 resources
identity-check the object instance as well as its id: object ids restart per
project (`object1`, ...), so id-only reuse could show the previous project's
baked texture after loading another project.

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

### Multi-world projects

Settings exposes **Enable Multi-World Project**, off by default. While disabled
the sidebar header has no world selector, so single-world projects stay
uncluttered. When enabled, the editor maintains a project-level list of worlds
in `state.multiWorldWorlds` (metadata plus prebuilt runtime payloads for
inactive worlds) and shows a **World** selector in the sidebar header with
`+ World` and delete controls. The first enable creates **World 1** from the
current scene; `+ World` creates and switches to a new empty world (fresh
default camera/environment, unique world and camera ids) and the selector
switches instantly between prebuilt worlds. Each world owns its own object
tree (objects, groups, attachments), cameras/camera clips/shots, vfx
colliders/triggers, animations/state machines/rig, voxel section, world
environment (`world`: HDRI, lighting, day/night, shader pack, ray tracing) and
saved orbit/camera view. Assets, material definitions, scripts, input bindings
and play settings stay project-level; object ids are globally unique across
worlds. Switching, adding or deleting a world clears undo/redo so snapshots
from one world cannot be applied to another. Worlds are strictly separate:
only the active world is rendered, edited and played, with no cross-world
interaction or teleporting yet.

`scene.json` stores enabled multi-world projects in an optional
`worlds: { enabled, activeWorldId, worlds: [{ id, name, objects, groups,
cameras, activeCameraId, camera, cameraAnimations, attachments, cameraShots,
animations, stateMachines, rig, colliders, triggers, voxel, world, editor }] }`
section; the top-level fields mirror the active world for backward
compatibility and single-world runtimes. Legacy documents without a `worlds`
section stay unchanged on save. All worlds' object assets and HDRI/shader-pack
assets are collected into the project manifest and bundle; inactive worlds are
prebuilt and their environments preloaded at open so switching needs no asset
I/O. The active world uses the existing `scene`/`runtime` paths; the standalone
runtime, Lili renderer and Lili export currently consume only the active
top-level world. Scripted API: `setMultiWorldEnabled`, `worlds`, `addWorld`,
`switchWorld`, `removeWorld`, `renameWorld`, and `measure().multiWorld`.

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
