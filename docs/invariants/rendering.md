# Renderer, backends, resolution and materials invariants

Numbered invariants for projectors and lenses, 3D paint sampling, WebGPU/WebGL2 backends, resolution policy, world lighting/HDRI, materials, scene compositing and render priority.

Original invariant numbers are preserved. Search by number, for example `rg "^103\\. " docs/invariants`.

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

35. **Do not silently drop a 2D construct when entering 3D.** 3D compilation
    currently refuses clip, mask and filter layers; the scene editor therefore
    bakes any object that uses them through the 2D pipeline first and projects
    that texture. Skulltula rendered as concentric unclipped rings in the scene
    until this fallback existed. The trade-off is fixed raster resolution —
    1280 px on the long side — so keep the vector path for objects without
    those effects.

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

49. **Render priority is a whole-object compositor override.** Sort by priority
    ascending, then depth descending. Higher priority paints later and wins
    regardless of camera distance; equal priorities must keep the old
    far-to-near order. It is not a z-buffer and must not bypass clipping.

74. **Scene objects composite per pixel only where order can change.** Two
    crossing planes have no single "on top" order: one is nearer on each side
    of their intersection line. `compositeEntryCanvases` draws the normal
    painter-order result directly, then finds the screen rectangles where
    non-parallel object planes overlap and runs the ray/plane fragment sort only
    inside those rectangles. Disjoint objects and parallel planes never pay the
    full-canvas pixel cost. `compositeProblemRects` is the gate; `tools/clip-check.mjs`
    still proves the crossing-plane flip.

77. **Resolution is derived from target pixels, never a fixed constant.**
    Fixed 256 px graph textures, 1280 px bakes, 4096 px source caps and 4x
    viewer ceilings were all independently arbitrary. The shared policy in
    `engine/src/resolution.js` derives view backing size, raster budgets,
    material texture size and bake size from the actual output. Static views
    settle at full DPR; only animated water may back off, and only from measured
    frame cost. Export may spend more time but must not shrink a texture below
    what the viewport already has. `tools/resolution-check.mjs` records the
    endpoints.

78. **A render cache key must include every lens parameter that changes the
    projection.** The object raster cache was keyed by the view matrix, size and
    object transforms. FOV, fisheye warp and orthographic scale do not appear in
    the view matrix, so moving the FOV slider or pressing Fit updated the camera
    and the selection overlay while the artwork stayed at the previous size.
    This was the "FOV slider sometimes does nothing" bug. Key by lens type,
    FOV, warp and ortho scale as well as the matrix.

103. **A perspective vertex shader must keep the divide in `w`.** Dividing
     `view.xy` by `view.z` and emitting `vec4(ndc, depth, 1.0)` makes varyings
     affine per triangle, so straight texture lines kink at the quad diagonal
     when the plane is tilted. Emit `vec4(view.x * scale, view.y * scale,
     depth * view.z, view.z)` instead. Runtime-check's single-line probe
     measures 29.18 px of deviation with the old form and under 2.5 px with the
     perspective-correct form.

104. **WebGPU needs a secure context, and headless SwiftShader needs the Vulkan
     path for canvas presentation.** `navigator.gpu` is undefined on
     `http://viewer.local`. Compute and texture readback work with only
     `--enable-unsafe-webgpu`, but the first canvas present destroys the device
     unless Chromium is also launched with `--enable-features=Vulkan
     --use-vulkan=swiftshader --use-angle=vulkan`. That Vulkan path does not
     expose WebGL2 in this build, so the parity harness runs each backend in its
     own browser process.

105. **A runtime-sized array cannot live in a uniform buffer.** `var<uniform>
     pathUniforms: array<PathUniforms>` fails WGSL validation with "must have a
     fixed footprint". Use a read-only storage buffer for a count-sized array,
     matching ProGPU's `PathUniforms` storage buffer, or give the uniform array
     a fixed length.

106. **WGSL reserved words reject shader compilation, and the failure is not a
     thrown JS exception.** `layout` and `target` are reserved; rename fields
     (`geometry`, `destinationBuffer`). `createShaderModule` and pipeline
     creation only surface the error through a validation error scope, so the
     probe harness pushes and pops one and reports the message.

107. **A reused coverage buffer needs every band to write its rows.** A fill's
     control bounds can sit above the flattened curve's real apex (cubic control
     points), and skipping empty bands leaves the previous fill's coverage in
     the reused buffer. The composite pass reads the whole fill rectangle, so
     the next fill paints that stale coverage as horizontal stripes. Keep empty
     bands with zero segments and dispatch them, or clear the buffer per fill.

108. **`renderFrame` returns `image.width`/`image.height`, not
     `texWidth`/`texHeight`.** The WebGL2 upload read `raster.texWidth` and
     passed `undefined` to `texImage2D`, producing a black texture while the
     frame loop still reported three draws. Accept either shape
     (`raster.texWidth ?? raster.width`) when handing a CPU bake to the
     uploader.

109. **The WebGPU vector path is a per-asset bake, not a per-frame path.** Solid
     fills are flattened once with the same 0.12 tolerance as `cpu.js`, uploaded
     as banded `PathRecord`/`Segment` storage buffers, and rasterized by a
     compute pass. Anything else (gradients, patterns, images, blend/effect
     layers, camera paints) falls back for the whole asset through the CPU
     reference and is reported in `fallbackReasons`; do not drop a construct
     silently. WebGL2 stays the default: on this SwiftShader host the 1024 px
     flat scene bakes in ~757 ms against ~47 ms for the CPU path and runs at
     ~33 FPS against ~58 FPS. The harness records those numbers; the default
     changes only when a real GPU beats them.

110. **Four X samples per segment are part of the coverage design.** ProGPU's
     `WindingRow` vector lanes were 2-3x faster than four scalar sample loops on
     the same probes. Keep the vec4 lane form, keep the per-band segment lists,
     and keep band height 16 (flat-multi 640x480: 199 ms, circle 512: 292 ms).
     `sampleGrid` is 4 by default; 8 is available for a quality pass.

120. **SwiftShader is the deterministic CI fallback, not the product renderer.**
     The app asks WebGL2 and WebGPU for `high-performance` adapters, and the
     browser uses hardware when it exposes one. `launchGpuBrowser` pins the
     SwiftShader Vulkan path because the GPU checks must be reproducible on
     machines with no GPU; that path has no WebGL2, so it runs one browser per
     backend. Do not treat those timings as hardware performance. Use
     `node tools/gpu-parity.mjs --hardware` for a hardware-first local run;
     `readGpuInfo`/`adapterInfo` report the actual adapter, and the settings
     status appends `software WebGL` or `software GPU` when the browser fell
     back. A real swap is a browser/driver setting (hardware acceleration on),
     not an application constant.

138. **Material evaluation is world-space and CPU is the oracle.** Checker,
     grid and triplanar presets evaluate from world position/normal in surface
     units, so scaling an object keeps tile size fixed (doubling a cube keeps
     checker size fixed: parity across scale is intentionally ~0.58 SSIM,
     MAE 44.9 because the pattern stays world-sized). Box/plane meshes are
     triangle lists (a box is 36 triangles / 108 vertices); the retained
     WebGL2 shader mirrors `evaluateMaterial` and matches the CPU rasterizer at
     SSIM 0.9985/0.9965, MAE 0.010/0.012. Perspective mesh depth must stay
     affine in `1/view.z`; linear view-z made a 20-unit floor's bottom face win
     half the pixels and dropped Lili parity from 0.9867 to 0.687.

146. **Sort solid mesh entries by their farthest AABB corner, in editor and
     Lili renderer alike.** A 400 x 20 x 400 floor cube's centre can sit nearer
     the camera than a 32 x 24 x 8 voxel railing standing on it, so sorting by
     object-centre distance put the railing first and the floor mesh painted
     over it in retained WebGL2 and the CPU compositor (the railing vanished
     in orbit view while staying visible in Play's camera). Map cube and voxel
     entries now use the maximum view-space z over their eight box corners;
     the Lili renderer's mesh draw list uses the same eight-corner key so
     editor Play and the exported game agree. Textured planes keep centre
     depth. The demo's Play camera, floor, railing and teal door stay visible
     from every orbit angle, and `lilis-check`/`voxel-check`/`video-check`
     remain green.

148. **CPU material shading and Play compositing must not allocate or reparse
     per pixel.** The Play demo originally measured 0-3 FPS: profiling 3 s
     showed 2.98 s of script time, dominated by `hexChannels` (7260 samples)
     and `renderMaterialMesh` (1146) because `evaluateMaterial` re-parsed three
     hex colours, allocated vectors and recomputed sin/cos for every covered
     pixel, and the map cube was re-rasterised every frame. Fixes:
     (a) `prepareMaterial` parses colours/trig/tile once and
     `evaluatePreparedInto` writes into a reusable scratch array with scalar
     math; the CPU rasterizer inlines barycentric/perspective interpolation and
     handles material or vertex colours without per-pixel arrays;
     (b) mapped-cube entries are cached like other static entries with the
     material properties in the cache key, so a static floor rasterises once
     per camera/material instead of every Play frame;
     (c) cached entry canvases are blitted only inside their projected object
     rectangle (4 px margin) rather than copying the full viewport four times;
     (d) a `opacity=".85"` rect in the demo hero created a full-canvas layer
     composite every frame, so the asset uses a solid tint instead.
     Measured after: Play rAF interval 16.67 ms, FPS meter 59-60, render
     frameMs ~6 ms, 178 fixed steps in 3 s; `material-check`, `lilis-check`,
     `video-check`, `voxel-check`, `anim-check`, `pick-check`,
     `renderer-check` and `extrude-check` stay green.

180. **HDRI is a cached Rendered-mode sky, never an Editor backdrop, and its
     environment light is spherical-harmonic.** `engine/src/hdr.js` parses
     Radiance RGBE (flat and RLE scanlines), converts LDR equirectangular
     images to linear float RGB, samples equirect directions, projects 9 real
     SH coefficients (raw radiance and Lambert-convolved irradiance/π), and
     rasterizes an ACES-tonemapped sRGB sky. The editor caches one 1024x512 sky
     per asset/rotation/intensity/exposure and draws it with tiled `drawImage`
     calls; camera orbit never samples the HDR per frame. Editor mode draws no
     sky (0 px change before/after loading); Rendered mode draws it behind the
     artwork; the workspace grid and outlines are hidden there (98.92 % of a
     background patch changed, rotation 98.86 %).
     `world.hdri.background` only affects Rendered; `world.hdri.lighting`
     controls automatic image-based lighting, while material Environment nodes
     still sample the environment when it is off. Continuous rendering measured
     60 FPS editor, 60 FPS Rendered HDRI, 59 FPS lit. The HDRI is a normal
     manifest asset (`assets/...hdr`) whose bytes round-trip through scene
     snapshots and project bundles.

181. **World lighting is opt-in, CPU/GPU-consistent, and vertex-lit on retained
     WebGL2 to hold 60 FPS.** `engine/src/lighting.js` is the shared model:
     ambient + HDRI SH irradiance + up to eight directional/point/spot lights
     (direction, position/target, range, cone angle/penumbra) plus material
     emitters. Directional/point/spot cards are authored in the World popover
     and serialized under `scene.world.lighting.lights`; `enabled` defaults
     false so Rendered mode's unlit artwork stays pixel-identical to Editor
     (0 px on an opaque artwork interior patch; the full viewport differs by
     18,860 px because Rendered removes editor overlays),
     and disabling lighting restores unlit pixels exactly (0 px). Lighting
     factors are not clamped before multiplying texture albedo; gamma-2
     encode/decode is shared by CPU and GPU. Retained WebGL2 compiles separate
     unlit and lit programs: unlit keeps the original fast shader; lit
     evaluates `lightingFactor` per vertex and leaves only
     `sqrt(texture² * v_light + emission²)` in the fragment shader (per-fragment
     lighting dropped the 1280x800 logo to 26-29 FPS on SwiftShader; vertex
     lighting restored 60 FPS lit). Lit programs compile lazily on the first
     lighting-enabled frame, so unlit/editor pages pay no extra shader compile
     or GPU-process memory. CPU legacy fallback shades per visible pixel
     by ray/plane intersection and the material mesh CPU oracle shades in its
     loop; CPU vs retained lit measured 2.23 % changed pixels, mean 7.76 levels.
     WebGPU has no lit shader and falls back to lit WebGL2 when lighting is on.
     `world-check` measured 157,415 px changed by lighting, 157,454 px by
     direction, 157,465 px by automatic HDRI light, and 59 FPS lit.

182. **Material output exposes generalized shape and surface channels; height is
     legacy-only.** The output node has Surface, Alpha, Emission, Offset
     (vec3), Normal, Roughness and Metallic. Offset is in normalized local
     object extents (0 = unchanged, ±1 = one primitive extent), compiled to a
     vec3 GLSL expression and consumed by the displaced-surface mesh; X/Y/Z
     are independently evaluated and the vertex shader projects all three
     axes through per-vertex Jacobians. Old documents with a `height` wire load
     a hidden legacy socket mapped to Offset Z `(v-0.5)*2`, so they keep
     rendering without the old primitive node becoming a menu item. The
     Surface Wave composite's Offset drives the Wind Waker water cube.

183. **Task-specific water nodes are editable composites over generalized
     primitives.** `Surface Wave` and `Water Surface` are stored subgraphs
     composed only of Math/Noise/Map range/Mix color/Combine/Split primitives
     and explicit typed Input/Output port nodes; the only task-shaped code left
     is the hidden legacy evaluator for old projects. Add → Composites lists
     built-ins, document composites and New composite (empty). Group wraps
     selected primitives into a stored definition, automatically exposing
     typed boundary ports and reconnecting external wires (material output and
     composite wrappers are excluded to avoid silent nesting); Edit composite
     (button, node Edit badge, double-click) opens the subgraph with a
     breadcrumb, Back, and port primitives in the Add menu. Editing a built-in
     stores an override in `graph.composites`, serialized with the object graph
     and restored by snapshots/projects. The Surface Wave expansion matches the
     closed-form sine formula to 1e-5; the water graph survives snapshot load
     with offset displacement intact.

184. **HDRI can light automatically or be controlled by material nodes; emissive
     materials become world lights.** `world.hdri.lighting` and
     `lighting.environmentIntensity` drive the automatic SH environment
     irradiance. The generalized Environment (HDRI) node exposes Radiance and
     Irradiance outputs sampled from raw SH scaled by `hdri.intensity`,
     independent of the automatic lighting flag and world lighting enabled
     state, so graphs can turn HDRI into colour/emission. A connected Emission
     output is shaded into the surface and also averaged into a point light for
     the rest of the scene, scaled by `lighting.emitterStrength`; the graph
     preview excludes its own emitter. `world-check` verified Environment-node
     emission [1,1,1], `emitters >= 1`, and 37,982 px changed when moving an
     emissive plane in front of the logo with emitter strength 4 vs 0 (with
     ambient/HDRI auto off).

186. **HDRI supports OpenEXR and separates lighting intensity from background
     opacity.** The World HDRI section accepts scanline `.exr` (uncompressed,
     RLE, ZIPS, ZIP via browser/Node `DecompressionStream`), Radiance `.hdr`
     and equirectangular bitmaps; EXR decoding handles HALF/FLOAT/UINT RGB or Y
     channels and downsamples to the 2048x1024 environment budget. Unsupported
     tiled/deep/multipart/PIZ/PXR24/B44/DWA files throw a specific message
     rather than decoding garbage. `world.hdri.lightingIntensity` and
     `world.hdri.backgroundOpacity` are independent fractions (UI shows
     percentages, both allow >100%); the legacy `world.hdri.intensity` aliases
     lighting intensity and old documents migrate to it. Background opacity
     0% hides the sky entirely (0 px difference from the normal viewport
     gradient in Rendered), 50% blends over the gradient (mean delta 83.53,
     exactly half of the full 166.99 sky delta), and 200% brightens the cached
     sky (patch luma 170.54 -> 203.75). Lighting intensity 0% -> 100% changes
     157,465 artwork pixels while changing 0 background pixels; hidden sky
     still lights 157,465 artwork pixels with 0 background difference. EXR
     uploaded through the real World file input decoded at 64x32 and changed
     98.92 % of the Rendered background patch. Shared `decodeHdrEnvironment`
     feeds editor, runtime and Lili; RLE/ZIPS/ZIP/NONE EXR fixtures round-trip
     with max sample error < 3e-8. `world-check` now records 131 assertions.

195. **Large meshes need real homogeneous near clipping, and face-camera
     billboards must not gate the retained path.** Two bugs surfaced when the
     demo camera moved inside the floor cube footprint. (a) The retained
     WebGL2 vertex shaders rejected any vertex with `view.z < near` by emitting
     a clip-space corner; when the camera stood inside the 400-unit floor cube,
     floor vertices behind the camera made the top face vanish and exposed the
     far side strip. All four programs now emit linear homogeneous clip depth
     with `w = view.z` (orthographic keeps `w = 1`) and let the GPU clip
     triangles crossing the near plane; the CPU material oracle clips an
     epsilon in front of `camera.near` because `projectView` returns NaN for
     `z <= near`, which had silently dropped every near-clipped triangle and
     painted the wrong cube face through the missing floor top. (b)
     `compositeProblemRects` treated a billboard-camera card crossing the floor
     plane as an intersecting-plane pair, dumping the whole Play demo to the
     CPU fallback (`glReason: "intersect"`). Face-camera cards are render-time
     billboards, not world planes; they now skip that per-pixel gate and rely
     on priority/depth painter order. `demo-check` stays on retained WebGL2 at
     60 FPS with the attached camera, `gpu-raster`/`gpu-parity`/`runtime-check`
     remain green, and `world-check`'s unlit artwork patch stays 0 px diff.
     Opaque intersecting planar quads now also stay on retained WebGL2 via quad
     depth writes (invariant 272).

200. **Render priority 0 lets geometry depth decide visibility; retained WebGL2
     depth-tests across objects within a priority group.** The slice demo's
     actor and door priorities (1 and 2) made the player always paint over the
     railing/floor regardless of distance; every demo object now authors
     `renderPriority: 0`. `runtime/backend-webgl2.js` accepts an opt-in
     `depthTest` used by `app/scene-gl2.js`: objects are drawn in priority
     groups (depth buffer cleared at each group boundary so higher priority
     still overrides depth), solid meshes write depth, and textured quads
     depth-test read-only (`gl.depthMask(false)`) so coplanar SVG part quads do
     not z-fight and cut seams through the character. `gl.depthMask(true)` is
     set before every depth clear: `gl.clear` honours the mask, and leaving it
     false skipped the clear and let the previous frame's depth reject newly
     exposed pixels when the camera followed a jump. The legacy CPU compositor
     treats cube/voxel entries as ray/box intersections and includes
     face-camera billboards in its per-pixel depth rects. `tools/depth-check.mjs`
     measures actor leg pixels: in front 2219 (CPU) / 2386 (WebGL2); behind the
     railing 60 / 631 (WebGL2 sees the legs through the railing's windows);
     from below the floor 0 orange, 61 brown and 75 antialias-fringe blue on
     both backends, with WebGL2 retained and no fallback. It also raises the
     Jump head key to -40 user units (outside the 40x44 viewBox), plays the
     clip and measures 1338 skin pixels in the retained WebGL2 frame, proving
     the elevated part is whole rather than clipped at the old container.
     Editor overlays have a persisted **Outlines through geometry** setting
     (`setpiece-xray-outlines`); off it hides page/selection outlines, triggers
     and camera wireframes whose screen-centre ray is occluded by a nearer or
     higher-priority entry.

234. **Premium rendering adapts preview resolution, and reports real timings.**
     `runtime/shader-pack-gl.js` runs 9+ fullscreen pack passes and the voxel
     raytracer runs per-fragment DDA, so interactive rendering scales their
     internal targets in quantized buckets (1, 0.75, 0.5, 0.35, 0.25, 0.2) and
     upscales in the final pass (pack) or through an offscreen RGBA8 FBO plus
     fullscreen blit (raytracing). `scene3d` adapts `premiumQuality` from the
     frame-to-frame rAF interval after paint (after a 2.5 s compile grace and
     only after two consecutive slow frames, so a stationary scene keeps full
     resolution); drag/raytrace previews honour both the drag quality and the
     adaptive bucket. A release/full render request resets premium quality to
     1, restoring the full-resolution frame. The pack renderer's `frameMs` was
     previously `timeSeconds * 1000` (seconds since renderer creation) and
     reported ~11.6 s for a 6 ms frame; it now measures the actual frame,
     reports `renderWidth/renderHeight/renderScale`, and deletes cached
     ping-pong FBOs once per frame instead of after every pass. The raytrace
     shader caps DDA at 24 steps during preview (96 at rest) and scales its
     viewport. The voxel probe's animated glowstone/lava ticks at 80 ms, so
     idle animation caps on-demand frames at ~12 FPS on software GL; adaptive
     preview scaling plus the 0.2 bucket lifted a BSL drag preview from 0.4
     FPS to ~4 FPS on this SwiftShader host, while hardware renders stay at
     full resolution because the first fast frames never enter adaptation.
     `--` pack archive and scratch files remain under ignored `out/`.

259. **Scene light objects are placeable, camera-style lights with animated
     colour, position and brightness.** A light is a regular scene object
     (`kind: 'light'`) stored in `doc.objects` with settings normalized by
     `engine/src/light-objects.js` (`type`: point/spot/directional, `color`,
     `intensity` brightness, `range`, `coneAngle`, `penumbra`, `enabled`).
     Its matrix places it and its local +Z axis (the camera object's forward)
     is the direction it shines; `lightAimMatrix` aims a new light at the scene
     centre from a point between the camera and the scene bounds, and Rotation /
     G-R / `lightAimMatrix` keep direction controls camera-like. Spot and
     directional light objects feed `prepareLighting` through `extraLights` in
     the editor (`collectSceneLightSpecs`), static `runtime/runtime.js` and
     `integrations/lilis/renderer.js`; directional specs flip forward into the
     shared surface-to-light convention. The editor **+ Light** button places a
     selected Spot light and enables world Lighting when it was off; the
     inspector edits Type, Color (swatch + hex), Brightness, Range, Cone
     length/penumbra and Enabled while hiding irrelevant scale/opacity/priority/
     face-camera rows. Editor-only overlay gizmos draw a bulb/sun marker, a
     directional arrow and a spot cone, and clicking the gizmo selects the
     light; the outliner shows LIGHT with a light-coloured swatch. Timeline
     properties for lights are Position, Rotation, Color and Brightness (hex
     colours interpolate channel-wise in `lerpValue`, 3-channel graph curves,
     colour picker in the timeline side panel); editing colour/brightness/
     position/rotation in the inspector while a timeline key is previewed
     writes keys at the playhead. Animated clip export now samples every track
     target, not just the first, so light tracks export with the scene, and
     `addLight`/`updateLight`/`removeLight`/`lightObjects`/`lightingFrame` are
     exposed on `window.__scene3d`. `tools/light-object-check.mjs` (53
     assertions) covers normalization, aim/direction, colour/brightness
     interpolation, automatic light naming and custom-name overrides, schema
     and bundle round-trips, placement/UI/picking, rendered red-vs-off/blue
     pixel changes, timeline UI keys and preview sampling, inspector key
     writing, animated png-sequence export and persistence; screenshots are
     `out/light-object-check/light-editor.png`, `light-timeline.png`,
     `light-rendered-red.png` and `light-rendered-dark.png`.

262. **Scene light objects auto-name by type unless the user gives a custom
     name.** `addLightObject` names new lights from their type
     (`Point Light` / `Spot Light` / `Sun Light` for directional) with
     `uniqueName` numbering (`Point Light 2`, ...). Lights track
     `lightAutoName` on the object (persisted by `scene-schema.js` and
     `objectFromDocument`): inspector Type changes through `applyLightPatch`,
     `updateLight({ type })` and API calls run `syncLightAutoName`, which
     rewrites the name to the new type's default with `uniqueNameWithin` while
     auto-naming remains active. `renameObject` (outliner rename) or
     `updateLight({ name })` sets `lightAutoName = false`, so later type
     changes leave the custom name untouched (even a custom name that looks
     like a default). Legacy documents without the flag infer auto-naming from
     the default name pattern. `light-object-check` (53 assertions) pins Spot
     Light → Point Light → Sun Light → Spot Light renaming, custom rename
     persistence through scene.json and project bundles, Point Light/Point
     Light 2 numbering, API auto-renames and custom-name preservation; the
     editor + Light screenshot remains `out/light-object-check/light-editor.png`.

263. **Planar artwork lighting is two-sided and shades the face toward the
     viewer.** `evaluateLightingFactor` (CPU oracle) and the shared
     `lightingFactor` GLSL (retained WebGL2 textured quads, mesh shaders,
     material graph compiler, runtime/Lili) negate the normal when
     `dot(N, V) < 0`. SVG/raster/shape planes have no back-face culling, so a
     wall/floor/bed rotated to present its back to the camera must be lit by
     lights on the camera's side and must ignore lights behind it; the old
     fixed local +Z normal shaded back faces ambient-only (walls gray, bed top
     dark) while back-lit planes such as the bed side popped bright from light
     through the sheet — the attached jail-cell project (not committed) showed
     exactly this. Front-facing closed meshes already have `dot(N, V) > 0`, so
     closed cubes/voxels/extrusions are unaffected. `app/graph-editor.bundle.js`
     was rebuilt with `npm run build:graph` so the graph preview shares the same
     rule. `world-check` (133 assertions) moved its material-emitter fixture to
     the viewer side (`[160, 90, -160]`), where the emitter now lights the
     logo's visible face (38,018 px changed); `two-sided-lighting-check` (12
     assertions) measures pure factors 1.248/1.248 front-vs-back, 0.0000 for a
     light behind the visible face, ambient 0.200, retained WebGL2 luminance
     239.4 vs 55.7 with 0 changed pixels across a 180° plane rotation, and CPU
     compositor parity 248.0/55.7 vs 239.4/55.7; screenshot
     `out/two-sided-light-check/two-sided-light.png`.

264. **Flat entries sort by plane distance and cull by world bounds, not centre
     view-z.** `sceneEntriesForCamera` still caches centre view-z in
     `entry.depth` for diagnostics, but flat entries (SVG/raster/shape planes and
     cube/extrusion caps, excluding mesh sides/voxels) set `entry.sortDepth` from
     the view-space plane intersection along the camera's forward ray,
     `(n·p) / n.z` via `planarEntrySortDepth`, and fall back to centre depth only
     when the plane is edge-on/near-behind. Centre depth is wrong for parallel
     planes at different heights whenever the orbit target is off-centre: in the
     attached jail-cell project (not committed), orbiting around the bed top with
     the default scene target put the floor's centre view-z nearer than the bed
     top's even though the floor plane was 68 units farther along the ray, so the
     floor painted over the bed in gray patches (`yaw -120°, pitch 25°, zoom 2.2`
     reproduced it; after the fix the floor stays behind the bed). The old
     `entry.depth > camera.near` filter also dropped a large plane whose centre
     crossed behind the camera while its visible area remained in front;
     `entryNearVisible` now tests the object's world corner bounds instead.
     `projectedObjectRect` treats any object crossing the near plane as
     full-frame for crop/problem rects, because near-clipped edges can project to
     infinity beyond the projected front corners. The 360-lens (`nearClip:
     false`) keeps its absolute-centre ordering. `plane-clipping-check` (8
     assertions) pins both bugs in retained WebGL2 and CPU compositors: a
     100×100 parallel pair offset in +X stays upper-blue `(32, 64, 208)` at the
     overlap across a 9-yaw sweep (20,926 red / 9,136 blue px), and a 1000×1000
     floor whose centre is ~93 units behind the camera renders 24,768 red px in
     the lower patch; screenshots `out/plane-clipping-check/parallel-planes.png`
     and `near-plane-floor.png`.

268. **Direct-light shadows are analytic, two-sided, and cached with the
     scene occluder signature on the CPU/legacy path.** World lighting used to
     have no occlusion term, so blockers lit straight through. `engine/src/shadows.js`
     normalizes world-space parallelogram occluders (`buildShadowContext`) and
     tests each light ray (`lightVisibility`): point/spot rays end at the light,
     directional rays continue to infinity, the origin steps toward the light
     with a length-scaled bias and a receiver skips its own occluder id. The
     quad test accepts hits from either face (matching two-sided planar art),
     and a blocked light is omitted from diffuse + specular while ambient and
     environment SH remain. `evaluateLightingFactor`/`shadeSurface` accept
     optional `shadows`/`receiverId`; existing callers default to no shadows.
     `scene3d.js` builds casters from each visible planar entry's `localSize`
     document rectangle and from all `object.faces` of cubes/extrusions (side
     walls included, even camera-culled faces), skips voxels/material meshes,
     and includes the shadow signature in the legacy raster cache key. The
     legacy viewport and CPU export pass the context to `shadeCanvasPlane`.
     The attached jail-cell project (not committed) originally took the CPU
     fallback because of its intersecting planes; since invariants 272-273 its
     flat planes stay on retained WebGL2 with the same soft bed shadow lightmap.
     Measured:
     `tools/shadow-check.mjs` (29 assertions after invariants 269, 273 and 280)
     runs unit oracle checks (point factor 2.481 lit -> 0.100 ambient shadow;
     directional offset shadow 0.100 vs clear 2.071; spot shadow 0.100, lit
     1.729, cone miss 0.100; flipped quad 0.100; self receiver 2.481) and a
     480x360 synthetic intersecting export now on retained WebGL2 with shadow
     lightmaps (point shadow luma 58.0 vs lit 204.3 vs blocker 226.4; hiding
     the blocker 58.0 -> 224.6; light object spot/point shadows 58.0 vs 204.3;
     unlit equal 150.7) plus live viewport cache invalidation (floor 58.0 vs
     blocker 226.7, hidden 224.7, restored 58.0) and multi-grid receiver
     visibility (wall 212.8, side wall 213.1). The 952x714 jail-cell CPU
     probe measured 548.8 ms with shadows vs 552.0 ms before (SwiftShader CPU
     compositor dominates; no measurable added frame cost); since invariants
     272-273 the same scene is retained WebGL2 instead. Screenshots:
     `out/shadow-check/point-shadow.png`, `no-blocker.png`,
     `spot-light-object.png`, `point-light-object.png`, `viewport-shadow.png`.
     Limitations: retained WebGL2 flat planes now receive planar shadows via
     lightmaps (invariant 273), but mesh/voxel/extrusion-side receivers and
     parts/padded scenes still fall back to CPU for exact shadows; the runtime
     has no shadow pass; raster occluders now use a compact alpha mask for
     cutout shadows while SVG vector artwork keeps its full document rectangle;
     voxels keep their own ray-tracing shadow pass.

269. **Shadow softness is a per-light authored control with an analytic,
     noise-free penumbra.** Each world light and light object carries
     `shadowSoftness` 0..1 (default 0.35; normalized/clamped by
     `engine/src/lighting.js`, `engine/src/light-objects.js` and
     `engine/src/scene-schema.js`, serialized in `scene.json` and project
     bundles). `engine/src/shadows.js` maps it to a cone of angular radius up to
     `MAX_SHADOW_SOFTNESS_ANGLE = 25` degrees. At the center ray's hit plane the
     cone cross-section is an ellipse: minor radius `t * tan(angle)` across the
     incidence plane and major radius `t * tan(angle) / |cos incidence|` along
     the in-plane projection of the light ray (for a plane perpendicular to the
     light the ellipse is a circle). The visible fraction uses the
     `diskHalfPlaneFraction` circular-segment CDF per quad edge slab with the
     ellipse support radius along that edge's in-plane normal, multiplied.
     Two regressions drove this: stretching a *circular* radius by
     `1/incidence` smeared the grazing bed side into a pointed floor spike past
     the bed corner; making the radius fully isotropic removed the spike but
     collapsed the same side's floor penumbra into a hard black stripe despite
     35% softness. The anisotropic ellipse keeps the corner rounded (unit
     corner point 1.713 both lit and shadowed) while the side plane's floor
     visibility gradients monotonically 1.01, 0.87, 0.72, 0.55, 0.38, 0.21
     across the penumbra. Full umbra deep inside, full light outside the tangent
     cone, smooth fades with zero slope at the tangent ends, and contact
     hardening because the cone grows with occluder distance. Softness 0 takes the exact crisp
     ray/quad path; partial visibility scales direct diffuse/specular while
     ambient and environment SH remain. No random sampling is used, so there is
     no grain or flicker, and the cost is one plane intersection plus a few
     trig calls per near-edge occluder. UI: the light-object inspector has a
     **Softness** slider + number field (0-100%, mirrors each other, writes
     `shadowSoftness / 100`; the existing spot penumbra input remains "Cone edge
     fade"); each world light card has **Shadow %** (default 35, stores 0..1);
     `addLight/updateLight/lightObjects` and
     `addWorldLight/updateWorldLight/lightingFrame` expose `shadowSoftness`.
     `lightingCacheKey` includes the rounded softness so cached legacy rasters
     and retained shadow lightmaps refresh when the slider moves. Measured:
     `tools/shadow-check.mjs` 29 assertions (hard shadow unit 0.100/1.984
     inside/outside; softness 0.8 1.001/1.120; grazing side-corner regression
     1.713 vs 1.713 plus the side-penumbra gradient 1.01..0.21; softness 1
     monotonic umbra-to-lit ramp; prepared default 0.35; retained viewport hard
     edge luma 87.6/219.5 vs softness 100 gradient 168.3/175.6; inspector default
     35, slider ->100 mirrors number and writes 1; world card 35 ->85 stores
     0.85 and prepared light 0.85),
     `tools/light-object-check.mjs` 54 assertions (default/clamp/round-trip and
     inspector slider/number edits to 0.7), and all lighting/shadow regressions
     passing; screenshots `out/shadow-check/softness-inspector.png` and
     `out/shadow-check/softness-controls.png`. The
     attached jail-cell scene renders its bed shadow with a soft gradient by
     default (0% on both lights returns the hard edge); retained WebGL2 flat
     planes now honour `shadowSoftness` through cached lightmaps (invariant
     273), while mesh/voxel receivers and the runtime still have no shadow
     pass.


272. **Retained WebGL2 resolves opaque intersecting planar quads and flat
     material-graph shape quads instead of falling back to the whole-scene CPU
     compositor.** Opaque textured quads (object opacity >= 0.999; zero-alpha
     texels discarded) now write depth in the scene-editor depth pass, so
     non-parallel opaque plane pairs resolve per pixel in the shared depth
     buffer. `compositeProblemRects(... { forRetained: true })` still falls back
     for transparent intersecting pairs and CPU/WebGPU keep their per-pixel
     compositor rules. A non-displaced material graph on a `shape`
     (`materialScene` + `materialRaster` data or canvas, no height/offset
     expression) is uploaded as a single unlit graph-texture quad; its graph
     preview already contains lighting, matching the CPU path's skip of
     `shadeCanvasPlane` for graph objects. `scene-gl2` refreshes that texture
     when `materialTextureVersion` changes, rebuilds base/flat resources when
     Editor/Rendered or graph presence changes, and guards a one-frame
     `pending` fallback while the async prepare pass catches up. Map-material
     cubes/voxels/extrusions remain unchanged; displaced or non-shape graph
     materials still return `material`. Measured: `tools/camera-perf-check.mjs`
     keeps a jail-like matrix of intersecting planes + a toon-gradient shape on
     retained WebGL2 with no fallback; the attached jail-cell project now stays
     on retained WebGL2 with 6 draws (`fallback: null`) instead of the CPU
     compositor, and a toon-gradient shape's retained vs CPU viewport differed
     by mean 0.01 levels / 0% pixels in the local probe.

273. **Retained WebGL2 planar receivers bake exact soft shadows into cached
     receiver lightmaps and tessellate vertex-lit receivers.** Shadow
     visibility depends on world surface position, lights and occluders, not
     the camera, so `ensureShadowLightmap` rasterises each eligible flat
     receiver's document rectangle into a 128x128 RGBA map (up to 4 lights per
     texture, a second map for lights 5-8) using the same
     `lightVisibility`/`buildShadowContext` oracle as the CPU path; the cache
     key combines the visibility-relevant lighting fields, sorted shadow-context
     key (`buildSceneShadowContext` sorts quads by id so camera depth order
     cannot invalidate it), receiver root matrix, document size and receiver id.
     Camera orbit/pan therefore reuses the maps with zero rebakes. The
     shadowed lit quad shader keeps per-light diffuse/specular evaluation in
     the vertex shader, passes `v_direct[8]` and samples the receiver lightmap(s)
     in the fragment shader; receiver quads are drawn with an adaptively
     tessellated grid (8-32 segments, ~one step per 10 world units) because
     4-corner vertex lighting under a point/spot light interpolated dark corners
     and measured up to 60 levels darker than CPU per-pixel shading. Eligible
     receivers are flat svg/raster/shape quads with no parts, zero animation
     padding, no material graph and lighting enabled; any other shadow receiver
     (parts/padding/transparent or mesh scenes) falls back to CPU with reason
     `shadow`, and material graph shapes are unlit just like the CPU path.
     Measured: `tools/shadow-check.mjs` 29 assertions keeps the intersecting
     synthetic scene on retained WebGL2, reuses 4 lightmaps across a camera move
     (~55-77 ms one-time bake), matches the CPU oracle numbers (shadow 58.0,
     lit 204.3, blocker 226.4; exporting `acceleration: "webgl2"`), and samples
     walls on different grid sizes (wall 212.8, side wall 213.1).
     `tools/camera-perf-check.mjs` 12 assertions measures 5 lightmaps baked once
     (~77-158 ms depending on host load), release frame 0.2-0.5 ms, and the
     SwiftShader software fallback with all walls now actually visible: orbit
     drag median 16.8-22.2 ms / avg 26.2-31.9 ms / backend max 5.9-6.1 ms;
     camera-view drag avg 43.6-55.9 ms; camera graph effect drag avg 53.9-59.8
     ms / backend max 0.7-1.5 ms. The test keeps strict 60 FPS hardware budgets
     (median <=20, avg <=24, camera drag <=30, camera graph <=36) for real GPUs
     and uses documented SwiftShader fallback budgets because the software
     rasteriser is an accepted CI exception in AGENTS.md. The attached
     jail-cell project (not committed) bakes 6 lightmaps once in ~77 ms; it stays
     retained with all walls drawn. Limitations: light position/direction/
     softness edits invalidate and rebake lightmaps; mesh/voxel/extrusion-side
     receivers and runtime have no planar shadow lightmaps.


280. **Tessellated shadow receiver grid VAOs must not leak ELEMENT_ARRAY_BUFFER
     bindings between grid sizes.** `ensureGridMesh(segments)` in
     `runtime/backend-webgl2.js` created and bound each grid's index buffer
     *before* binding its new VAO. Because `ELEMENT_ARRAY_BUFFER` binding is
     part of the currently bound VAO state, creating grid N while an earlier
     grid VAO was active overwrote that earlier VAO's index buffer with grid
     N's buffer. On the next draw of the earlier grid, `drawElements` exceeded
     the swapped index buffer and raised `INVALID_OPERATION` (1282), so whole
     shadow receivers vanished on subsequent frames in the Rendered editor
     viewport while a one-frame export or first frame could still look intact.
     The editor screenshot showed only the detached plain Plane and bed (the
     surviving grid sizes) with all jail walls/floor missing; the same failure
     produced the reported glitched rendered view. `ensureGridMesh` now binds
     the new VAO first, attaches the vertex buffer/attributes, then binds and
     uploads the index buffer inside that VAO. Regression: `shadow-check`
     asserts walls on grid 30 stay drawn in the live viewport
     (wall 212.8, side wall 213.1) and `camera-perf-check` samples the jail-like
     wall pixel after caching mixed grid 14/11 receivers (luma 158.9 at
     [667,479]); `tools/shadow-check.mjs` now has 29 assertions and
     `tools/camera-perf-check.mjs` 12.


284. **Shadow-only lights cast shadows without contributing illumination.**
     World lights and light objects accept `shadowOnly` (default false,
     normalized by `normalizeWorldLight`/`normalizeLightObjectLight`, emitted
     by `lightObjectSpec`, serialized in `scene.json` and project bundles, and
     counted toward the eight-light cap). In `evaluateLightingFactor` a
     shadow-only light skips direct diffuse/specular accumulation entirely;
     when shadows are present and visibility < 1, it subtracts the blocked
     share of its would-be direct contribution (`base * attenuation * ndotl` +
     specular, scaled by `1 - visibility`, clamped at zero before emission) so
     unblocked/out-of-cone surfaces are unchanged while its occluded silhouette
     and soft penumbra darken existing ambient/environment/other-light
     lighting. Intensity/colour scale shadow darkness; type/position/direction/
     range/cone/penumbra/shadowSoftness keep their normal shadow geometry.
     `lightingUniforms` adds `shadowOnly: Float32Array(8)` and the shared GLSL
     block declares `u_light_shadow_only[8]`; `lightingFactorSpec` skips
     shadow-only entries (unshadowed/mesh paths never add light), while the
     retained WebGL2 shadow fragment computes `v_direct * mix(vis, vis - 1.0,
     mode)` and clamps factor to zero to match CPU emission behavior.
     `app/graph/compile-glsl.js` uploads the new uniform for material graph
     previews. UI: world light cards have a `Shadows only` checkbox
     (`[data-world-field="shadowOnly"]`) and the light-object inspector has
     `#light-shadow-only`; both mirror and edit the field. Measured by
     `tools/shadow-only-light-check.mjs` (16 assertions): CPU ambient 0.100 ->
     shadow 0.000 vs unblocked 0.100, normal lit 1.729, soft penumbra monotonic
     0.000/0.012/0.029/0.045/0.058; browser retained WebGL2 baseline 58.0/58.0
     -> shadow 0.0/unblocked 58.0, normal unblocked 215.3/shadowed 58.0, CPU
     parity 0.0/58.0, world-card and inspector toggles plus schema round-trips.
     Limits: shader packs use their own day/night sun instead of world/light
     objects; unshadowed mesh/voxel receivers and the runtime have no planar
     shadow maps, so shadow-only lights are inert there.


285. **Light colour is premultiplied by opacity so shadow-only lights can be
     tinted and faded.** Every world light and light object stores `opacity`
     in 0..1 (default 1, UI 0-100% on `#light-opacity-range`/`#light-opacity`
     and world card `[data-world-field="opacity"]`). `normalizeWorldLight`,
     `normalizeLightObjectLight`, schema normalization, light inspector
     patches and `addWorldLight`/`updateWorldLight` clamp it; `prepareLighting`
     multiplies linear RGB by `intensity * opacity` before producing the
     light colour used by CPU, retained WebGL2 and graph shaders. Normal lights
     therefore dim (opacity factors 0.10 / 1.35 / 2.60; browser 50% opacity
     lit luma 215 -> 161); shadow-only lights scale their shadow subtraction
     (CPU 0.000 / 0.031 / 0.150 with opacity 1 / 0.5 / 0) and colour tints it
     channel-wise (white shadow [0,0,0] vs red shadow [0,57,71] from ambient
     floor [46,57,71]). Opacity does not change shadow visibility maps, so
     retained lightmaps are reused while the shader colour uniform updates and
     CPU canvas caches invalidate through the colour-bearing lighting key.
     Regression: `tools/light-shadow-quality-check.mjs` (23 assertions,
     including browser world-card/light-object UI and schema round-trips).

286. **Shadow quality is a world LOD with per-light inherit/override.**
     `world.lighting.shadowQuality` (default `medium`, schema-normalized) and
     per-light `shadowQuality` (`inherit` default or low/medium/high/ultra)
     live in `engine/src/shadows.js` helpers. Levels map to retained WebGL2
     receiver lightmap sides 64/128/256/512 px and receiver grid caps
     16/32/48/64 (about one step per 10 world units, minimum 8); medium
     preserves the historical 128 px / 32-grid setting so default bake cost and
     60+ FPS remain unchanged. `prepareLighting` resolves each light's
     effective level; `shadowLightingQuality()` picks the strongest resolved
     level because a receiver packs up to eight channels into one/two shared
     RGBA maps; `ensureShadowLightmap` uses that side/grid and includes the
     effective per-light quality in `shadowVisibilityLightingKey`, so world or
     per-light changes debounce one settled rebake and update textures in
     place. The cache is capped at 64 entries and 64 MB (an Ultra map pair is
     2 MB). UI: world `#world-shadow-quality` in the Lighting section, world
     card `[data-world-field="shadowQuality"]`, light inspector
     `#light-shadow-quality`; `window.__scene3d.setWorldShadowQuality()` and
     update APIs script it. Measured by `tools/light-shadow-quality-check.mjs`:
     default Medium bakes 2 maps at 128 px/grid 32 (~13 ms); Low 64 px/grid 16
     with 80 ms debounce; High 256 px/grid 48 (~136 ms); Ultra 512 px/grid 60
     (~172-185 ms one-time); world-card per-light High overrides world Ultra
     (256 px), single-light Low overrides world Ultra (64 px), Inherit follows
     world Low; Ultra vs Low changes 1,436 rendered penumbra pixels. CPU
     compositor/export stays per-pixel analytic and ignores LOD; unshadowed
     mesh/voxel receivers and runtime have no planar lightmaps. `measure()
     .shadowLightmaps` exposes `side`, `grid`, `quality`, and `qualities`.
