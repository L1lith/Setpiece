# Commands

Render, parity, browser-check, screenshot and server commands. Run `node tools/<name>.mjs` for the relevant subsystem check after changes.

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
node tools/3d.mjs --self-test                  # 3D projection/placement invariants
node tools/camera-check.mjs                    # bounded FOV/fit/alignment assertion suite
node tools/camera-animation-check.mjs           # multi-camera, camera clips, Play/Lili parity
node tools/attachment-check.mjs                 # attachments, follow lag, demo Play/Lili
node tools/input-check.mjs                      # Lux-Pad actions, movement frames, locked camera rig
node tools/easing-check.mjs                     # timing functions + timeline easing visualization
node tools/camera-shot-check.mjs                # reveal camera shots, preview, Play/Lili transitions
node tools/timeline-event-check.mjs             # timeline events, loop firing, stacked instant lane
node tools/clip-check.mjs                      # crossing planes must flip per pixel
node tools/depth-check.mjs                     # priority-0 depth occlusion, floor/railing/player
node tools/light-object-check.mjs              # light objects: placement, direction, color/brightness animation, export
node tools/size-units-check.mjs                # object Size: world units default, relative scale toggle, parts, timeline, pinned cards
node tools/two-sided-lighting-check.mjs       # planar back-face normals: viewer-facing flip, CPU/WebGL2 parity, light behind
node tools/shadow-check.mjs                   # direct-light planar/cube shadows: CPU oracle, softness, rendered export, cache invalidation
node tools/camera-graph-check.mjs               # camera graphs: Camera image/output nodes, effects, templates, persistence
node tools/shader-nodes-check.mjs               # Principled BSDF + shader closures/utilities, palette, template, CPU/GPU parity
node tools/raster-shadow-check.mjs              # raster decoder, cutout alpha shadows, billboard crop, held shadow rebakes, fisheye retain/export
node tools/shadow-only-light-check.mjs          # shadow-only lights: no illumination, shadow darkening, UI toggles, CPU/GPU parity
node tools/light-shadow-quality-check.mjs       # light colour/opacity, world shadow quality levels, per-light quality override
node tools/multi-world-check.mjs                # multi-world setting, selector, independent worlds, payload persistence
node tools/align-first-check.mjs                # First selected alignment anchor for align/edge align
node tools/camera-outliner-check.mjs            # camera/group context menus, View action, camera row drag reorder
node tools/object-lighting-check.mjs            # per-object Disable lighting (inspector/WebGL2/CPU/round-trip)
node tools/transform-modal-check.mjs            # G/R/S hotkey switching with axis lock + numeric modal entry
node tools/camera-perf-check.mjs                # retained WebGL2 camera drag budget, shadow lightmap reuse, camera graph effect
node tools/plane-clipping-check.mjs           # parallel plane order and near-plane culling, retained/CPU
node tools/color-picker-check.mjs              # shared color picker: HSV/HSL/RGB, eyedropper, every editor surface
node tools/rotation-check.mjs                  # circular multi-turn R rotation across preview quality/overlays/camera view
node tools/group-menu-check.mjs                # outliner Make group / Ungroup context actions and nested groups
node tools/pick-check.mjs                      # rendered-pixel picking, groups, scene names
node tools/extrude-check.mjs                   # vector/face extrusion, history, project round-trip
node tools/project-check.mjs                   # scene save/load/bundle/HTTP round-trip
node tools/svg-image-check.mjs                 # ordinary SVG with embedded raster, both viewers
node tools/home-check.mjs                      # homepage tabs/links, mobile layout, Pages build
node tools/demos-check.mjs                     # demo gallery, source viewer, launch URLs, Play
node tools/build-demo-projects.mjs             # rebuild demo scene.json + SVG assets
node tools/build-demo-thumbnails.mjs           # recapture demos/thumbs/*.webp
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
node tools/terrain-check.mjs                 # terrain plugin API, infinite preview/origin, built-ins, uploads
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
