# Preview, drag, retained rendering and performance invariants

Numbered invariants for preview quality, drag budgets, retained vector paths, live water, stacked canvases, GPU picking/fallback, startup deferral, continuous rendering and measured performance.

Original invariant numbers are preserved. Search by number, for example `rg "^103\\. " docs/invariants`.

31. **Preview overlays must use the same scale as the preview bitmap.** During
    a drag the scene renders at 0.62x and the bitmap is drawn up to the canvas,
    but the grid and page outline were still projected with the 0.62x camera in
    raw pixels, so they slid away from the artwork until the next full-res
    frame. Scale every projected overlay by `canvas.width / render.width`.

95. **The compositor must not pay per-pixel for scenes that cannot cross.**
    `drawEntriesDirectly` handles painter-order cases; `compositeProblemRects`
    collects only overlapping different-object pairs with non-parallel planes.
    The per-pixel loop runs inside those rectangles, not the whole canvas. The
    old full-canvas ray/plane loop was 50-90 ms for two objects; the direct path
    is ~1 ms.

96. **Never read a graph surface back just to average a colour.** `sampleCanvasColor`
    copied a 1024×1024 WebGL canvas to 2D once a second and cost hundreds of ms
    under software rendering. The water shader now passes its `waterColor` in
    the preview payload, and the app derives the side sample from it. No live
    WebGL readback is used for side colour.

97. **The live water surface is resolution-adaptive, not disabled.** The
    displaced top starts at 512 px internally (max 1024, min 256) and its
    internal size follows the current render quality, so a 0.35 preview does not
    request a 512 px mesh. Slow full-quality redraws lower the mesh resolution;
    fast frames raise it again. A shader compile or material upload gets a 1.2 s
    grace, and water quality gets a 1.5 s startup grace, so a cold frame does not
    pin the session to flat/low quality. Do not replace a live surface with a
    cached flat top merely because the camera is moving. CPU mode is the only
    flat-top path; export always renders the displaced mesh.

98. **Preview quality starts at full and backs off only against the frame
    budget.** Orbit/camera drags used to render at 0.15 scale unconditionally,
    which made a live water cube look flat even on a machine holding 60 FPS.
    Drags now start at quality 1, measure render + paint, step down only when the
    budget cannot hold, and always request a full render on release. Water
    material ticks run at ~6.7 Hz (4 Hz during camera interaction) and use the
    drag quality while dragging. A slow
    startup must not leave `waterQuality` at its old preview value: it now
    recovers when frames are cheap.

111. **Scene-editor renderer mode is a backend choice, not a scene style.** Auto
     warms each mode before timing, compares median frame time, and uses a
     margin (5% for renderer, 10% for style) so cold caches and measurement
     order do not decide. Style Auto skips measurement when the scene has no
     material/cube because Editor and Rendered are identical there. Headless
     screenshot/regression harnesses default to WebGL2/Editor when no preference
     is stored; the interactive app defaults to Auto. `tools/renderer-check.mjs`
     sets Auto explicitly and drives the real settings selects.

112. **Do not `drawImage` a WebGPU canvas into the 2D canvas to preserve
     layering.** That copy read the WebGPU surface back on every frame and cost
     ~300 ms/frame under SwiftShader. Use stacked canvases: `#view` for
     background and grid, `#water-view` for the transparent displaced-water
     surface, `#gl-view` for the retained WebGL2 vector scene, `#gpu-view` for
     the WebGPU scene, and `#overlay-view` for selection, camera icon, origin
     marker and gizmo. Pointer events stay on the underlay; the GPU/water layers
     are `pointer-events: none`.

113. **Every retained quad that samples a baked SVG needs the V flip.** The CPU
     reference maps y-down user-space geometry through `artworkPlacement`, and
     `renderFrame` writes top-down RGBA which `texImage2D` uploads unflipped;
     the retained quad's UVs therefore display the texture vertically inverted
     unless `flipY` is on. The editor already passed it, while the runtime and
     Lili renderer left it off — invisible on symmetric art and horizontal
     probes, and masked in `lilis-check` until the floor-order fix made the
     asymmetric prop visible (the Lili frame showed it upside down). Passing
     `flipY: true` in `runtime/runtime.js` and `integrations/lilis/renderer.js`
     restored orientation and raised editor/Lili parity from SSIM 0.9790/MAE
     1.21 to 0.9989/0.12. `gpu-parity` and `runtime-check` stay green; WebGPU's
     quad shader has the same frame-uniform flag, so both backends agree.

114. **GPU picking is a click-time ID pass, not a CPU raster cache.** The pick
     fragment discards alpha <= 8/255 and writes the object ID; the host reads
     one pixel back. Dense back-to-back readbacks are not the interaction the
     picker is designed for and made a test grid scan flaky. Probe a few known
     pixels (one hit, one miss) instead.

115. **A GPU fallback frame must hide the GPU canvas.** If WebGPU cannot draw the
     frame (cube, material, fisheye, intersecting planes, or pending resources),
     `renderLegacy()` hides `#gpu-view`; otherwise the last retained scene stays
     composited over the legacy result. A successful GPU frame re-shows it.

116. **Camera drags render on animation frames, not on pointermove.** Demand-only
     `requestRender(0.15)` made the FPS meter follow the pointer event rate: a
     40 Hz mouse read as 40 FPS even when a preview frame took 5 ms. Start a
     preview rAF loop on pointerdown, keep previewing while the pointer is held
     still, and stop it before the release full render. The meter then reports
     the render/display rate instead of the mouse polling rate. No pointermove
     or camera-drag helper may call `requestRender(0.15)`: it fights the
     adaptive drag quality and made the live water cube flat again.

117. **The preview budget includes paint, not just raster.** `renderMs` covered
     compile + raster + composite, so an expensive background gradient, grid,
     upscale or final canvas composite still showed up as a drag-time dip.
     Cache the viewport background by canvas size, use nearest-neighbour
     upscaling while dragging, and adapt preview quality from 1.0 down toward
     0.2 from `renderMs + paintMs`. The water mesh surface also scales with that
     quality, and the release frame is always full resolution.

118. **Startup must not wait for Auto measurement.** Apply a cached or default
     backend/style immediately, defer Auto to an idle callback, and persist the
     measured winner. Do not initialize a WebGPU device for a cube/material
     scene (`unsupportedSceneObjects` rejects it first); do not benchmark CPU
     for a material scene when WebGL2 is available; and derive the live FPS from
     the existing frame ledger instead of rendering 400 ms of forced full-quality
     frames. The default vector scene never mounts Rete; the graph editor and
     water template are built only for the opt-in `?water=1` demo.

119. **Drag performance follows the real frame interval and backing size.**
     Every render request is clamped to `dragQuality` while dragging. The drag
     loop measures the animation-frame interval (not just `renderMs`) and steps
     quality down when the display is not holding ~60 fps. After real movement
     the *legacy* backing store drops to DPR 1 and is restored before the
     release frame; the live water mesh is capped at 384 px during the drag. A
     retained backend draws a handful of textured quads per frame, so it keeps
     the authored DPR-2 backing store and quality 1 while the camera moves.
     Halving its backing store bought no frames and made the artwork soft, which
     is exactly the "vectors must stay sharp while moving" requirement;
     `editor-perf-check` now asserts retained keeps DPR 2 and legacy still drops.
     Measured on this software host: retained SVG drag quality 1, 60 fps;
     legacy extrusion drag settles at 0.2 because its full-quality frame is
     ~350 ms at DPR 2 (see 130).

121. **When the displaced water mesh misses the drag budget, use two textured
     triangles, not a flat solid top.** The material raster is copied to a 2D
     canvas at a throttled rate; the drag preview draws the cube top with two
     affine texture triangles, keeping the foam/colour live without a per-frame
     WebGL-to-2D readback. The quad is only a drag preview; the displaced mesh
     returns on release. It is deliberately a geometry approximation, not a
     lower-resolution solid.

122. **The displaced water surface lives in its own transparent WebGL overlay.**
     A top-face entry stays in the 2D compositor only as a transparent ordering
     placeholder; the live mesh is drawn into `#water-view` and composited by the
     browser, so no per-frame WebGL-to-2D readback is needed. The overlay is
     cached between camera/material-version changes, sized to the preview and
     CSS-scaled to the viewport region, with selection on `#overlay-view` above
     it. Export still renders the mesh into its own offscreen canvas.

123. **A vector-only scene gets a retained WebGL2 path too.** `app/scene-gl2.js`
     CPU-bakes each document once and draws one textured quad per object into
     `#gl-view`; `scene-gpu.js` does the same through WebGPU. Auto starts a
     vector-only scene on hardware WebGPU when available, otherwise retained
     WebGL2; CPU is the legacy fallback. Retained frames ignore preview quality,
     so vector edges stay sharp while dragging. Rendering stays on-demand while
     still; only the Continuous rendering setting drives an idle frame loop. The
     CPU textures double as the picking source, sampling the baked alpha at the
     ray/plane UV so transparent logo corners still click through.

124. **Continuous rendering is an explicit setting, not the idle default.**
     `#continuous-render-toggle` is off by default and stored in localStorage.
     When on, a rAF loop requests a full render every frame so the FPS meter
     reflects the draw rate; when off, normal on-demand rendering stops when the
     scene is still. Do not add a permanent idle render loop to make the meter
     look busy.

130. **Performance is measured, and the headless guard is not a renderer
     choice.** Three separate 10x costs were found by timing, not by reading:
     (a) `componentPixels` in `silhouette.js` kept a `Set` of `"x,y"` strings
     and one object per filled pixel. On a 2048 px alpha mask that was 9 s of
     the 11 s Skulltula extrusion; the same walk over a `Uint8Array` mask and an
     `Int32Array` queue is ~75 ms, and the trace now runs on a max-pooled
     768 px alpha mask because the contour is simplified to at most 1000 points
     anyway, and that budget is a frame-rate budget: one quad is one Canvas fill
     and stroke per frame.
     (b) `addDocument` baked filtered artwork at 1280 px synchronously, 4.5 s
     for one Skulltula add. It now starts at 768 px (1.4 s) and
     `syncBakedResolutions` raises it on the first full-quality frame.
     (c) `HEADLESS_RENDER` gated the retained WebGL2 backend off, and
     `navigator.webdriver` is also true in the operator's embedded preview, so
     real sessions fell back to the CPU compositor at drag quality 0.2. The
     guard stays for animation cadence and default choices, not for the
     renderer: harnesses that need deterministic CPU pixels select CPU
     explicitly. With it removed, a vector drag holds quality 1 at 60 fps.
     A tempting fix that measured worse: batching every same-colour side wall
     into one compound `Path2D`-style path before filling. One fill plus one
     round-joined stroke over hundreds of subpaths took the composite from 55 ms
     to 244 ms; per-quad fill and stroke stay. `measure()` reports
     `render.addCost`, `objects[].extrusion.cost` and `extrusion.blend` so the
     next measurement does not need new instrumentation.

149. **The FPS meter says Idle when on-demand rendering is stopped.** The
     meter counts actual renders in the last second; an idle orbit view with
     Continuous rendering off produced 2-5 trailing renders from startup or
     Auto measurement and displayed "2 FPS" while interaction was a full 60 Hz,
     which read as a broken renderer. `updateFpsMeter` now shows `Idle` when
     fewer than two frames were drawn, and `measureLiveFps` returns `null` for
     that case so the status line omits a meaningless rate. During Play,
     dragging, continuous rendering or water animation the real rate is shown
     (59-60 FPS on the demo).

155. **Play animation and camera drags run on retained WebGL2, not the CPU
     compositor.** `renderWebGL2Retained` no longer refuses every animated
     frame. Whole-object position/rotation/scale/opacity tracks are already in
     `entry.root` / `displayOpacity`; part animation is a small SVG texture
     re-render inside `scene-gl2` using the same 2x3 part transforms as the Lili
     renderer. The texture follows projected backing pixels in stable buckets
     (64..1024) and rebuilds the flat scene only when the bucket changes;
     unsupported part animation falls back with `reason: 'animation'`, and
     clearing Play/preview restores the unanimated texture. This removed the
     full-view CPU fallback that made Play depend on JS rasterisation for the
     whole scene. Supporting changes measured on the software host:
     (a) WebGL2 mesh material shaders are specialised per preset (color,
         checker, grid, triplanar), rotation cos/sin are uniforms, checker/grid
         world-plane UVs are computed per vertex, and opaque meshes skip GL
         blending; the full Play floor on SwiftShader went from 11 FPS to
         ~43-50 FPS at DPR 1 (DPR 2 remains GPU-fill-bound on SwiftShader; the
         hardware target is measured with `--hardware`).
     (b) `drawWorldGrid` and `drawAxisGuides` batch constant-alpha pieces into
         ~20-40 Canvas paths instead of ~2000 individual strokes; camera-view
         Play paint dropped from 24.6 ms to ~1 ms at DPR 2.
     (c) Play's retained path reports `partUpdates`/`partUpdateMs` in
         `sceneGL2.measure()`; `demo-check` asserts `retained === true`,
         `glReason === null` and `partUpdates > 0` while Pip animates.
     The CPU compositor remains the fallback when WebGL2 is unavailable and is
     still used by deterministic CPU-pixel checks.

164. **Part editing stays interactive by adapting the CPU re-raster bucket, not
     by dropping frames.** Every pointer move during a part transform changes
     the authored part matrix, which invalidates the retained SVG texture.
     Re-rasterising the whole DeepSand logo through the CPU reference at its
     projected 1024 px bucket measured 241 ms per update (4 FPS at DPR 2,
     reported by the operator as 0-5 FPS with the pencil tool). `scene-gl2`
     now receives `partPreview` / `partAdaptive` flags from the render entries
     and chooses a part texture bucket from `PART_BUCKETS` starting at 128 px
     during an active part drag or animation preview, measuring each update:
     above `PART_PREVIEW_BUDGET_MS` (5.5 ms) it drops one bucket, below half
     the budget it raises one toward the projected target, and when the drag or
     animation ends the next render forces the full projected bucket even when
     the transform signature is unchanged (`previewBucket` reset triggers the
     upgrade). Camera drags are untouched: the retained scene still draws the
     existing full-resolution textures at DPR 2. `animation-bounds.js` also
     reuses one user-space scene per document for padding bounds, because
     `applyPartTransforms` always recomputes matrices from locals. Measured in
     the editor at DPR 2: Pip drag update 14 ms -> 3.7 ms, DeepSand logo drag
     update 241 ms -> 3.7 ms; in the software WebGL host the logo drag rose
     from 4 to 22 FPS, with the remaining frame time being the SwiftShader
     floor/canvas fill (the hardware target is 60+). The full-quality texture
     is restored on release/confirm, so resting and exported artwork keep the
     original resolution.

178. **Image and animation exports are GPU-accelerated through the retained
     WebGL2 path, yield to the browser, and fall back to the exact CPU
     compositor only when needed.** Animated export previously called
     `renderExportCanvas` (CPU AET path rasterisation) synchronously for every
     frame on the main thread; 300 frames of 1720x1960 artwork blocked the
     browser for minutes. `createGpuExportSession` now creates a detached
     WebGL2 canvas (`preserveDrawingBuffer: true`) with a fresh
     `createSceneGL2Renderer` configured with an export `bakeTarget` and
     `EXPORT_PART_BUCKETS`; `scene-gl2` parameterises its former 1024 px
     constants and honors `clearColor` per render. The session bakes each
     object's texture once at the largest projected object extent * 1.1
     (at least 1024 px, capped by MAX_SOURCE_SIDE), yields between object
     preparations, then each frame runs `sceneEntriesForCamera` +
     `retainedRenderEntries(..., { partAdaptive: false, includeSelection: false,
     includeModal: false })` and draws retained quads/meshes. White/black/
     transparent backgrounds use the WebGL clear colour (the canvas itself is
     encoded or passed to VideoFrame); Viewport gradient composites the GPU
     frame onto the cached 2D gradient canvas. Scenes with baked
     clip/mask/filter documents (`object.baked`), unsupported scene objects
     (cubes without material, non-flat material graphs, water top meshes),
     fisheye lenses, transparent overlapping non-parallel planes or
     parts/padded shadow receivers fall back to `renderExportCanvas`; opaque
     intersecting planes and flat shape material graphs now export retained
     WebGL2 (invariants 272-273). A failure during encoding restarts the whole
     animated export on CPU so output is never partial. Still export takes the
     same session (and encodes the blob before disposing the context, because
     losing the context clears the WebGL drawing buffer). `exportAnimatedScene`
     awaits `yieldToMain` (requestAnimationFrame with a 20 ms timeout so
     background tabs cannot stall) after each frame, calls `onProgress` for
     `preparing` / `rendering i / N` / `packaging`, and uses fflate's
     asynchronous worker-backed zip with `zipSync` fallback. Results report
     `acceleration` and `timings.prepare`. Measurements on this SwiftShader
     host: 30 frames at 1720x1960 (1 s, MP4) went from 2.47 s wall / 1654 ms
     maximum main-thread gap / 854 ms texture preparation to 1.49 s wall /
     318 ms max gap / 221 ms preparation after projected-size baking and rAF
     yields; the full 10 s 300-frame 1720x1960 30 fps MP4 export finished in
     12.28 s wall with `acceleration: "webgl2"`, 270 ms preparation and a
     368 ms maximum gap while timers kept firing during rendering. `video-check`
     pins `acceleration: "webgl2"` for the still and animated PNG-sequence
     exports, still-vs-frame-0 MAE 0.0172, and Play export MAE 0.769 (1.1 %
     over 48) against the CPU editor Play frame. The CPU fallback remains the
     oracle for unsupported scenes; there is no WebAssembly build.


278. **Camera drag quality follows render cost, not vsync wait.** The camera
     drag loop previously computed `cost = max(renderMs + paintMs, rAF
     interval)`, so a 60 Hz display's ~16.7 ms frame interval exceeded the
     13.5 ms step-down threshold even when the retained WebGL2 backend took
     0.2 ms. Every camera drag therefore walked quality down to 0.2 despite
     holding 60 FPS. `missedFrame = interval > 20` now decides whether the
     interval contributes to cost; otherwise the measured render + paint cost
     drives the quality governor (drop above 18 ms to a 0.2 floor, above
     13.5 ms toward 0.45, recover below 10 ms). Retained WebGL2 drags now stay
     at full drag quality 1. Measured on the attached jail-cell project (not
     committed; 128 px cached lightmaps): idle/full-quality ~0.1-0.2 ms,
     6 draws, no fallback, 6 lightmaps baked once in 76.8 ms, and 120 orbit
     drag frames at 16.7 ms animation intervals with `dragQuality` 1 and
     `frameMs` 0.1-0.2 ms (previously fallback `material`/`intersect`, 115 ms
     idle and drag p95 ~171 ms). Once invariant 280 restored the walls that
     the grid-VAO bug had been silently dropping, the same scene renders the
     full room and SwiftShader fill cost rises: `tools/camera-perf-check.mjs`
     (12 assertions) measures 5 lightmaps baked once in ~77-158 ms, full-quality
     release 0.2-0.5 ms, orbit drag median 16.8-22.2 ms / avg 26.2-31.9 ms /
     backend max 5.9-6.1 ms, camera-view drag avg 43.6-55.9 ms, camera graph
     effect drag avg 53.9-59.8 ms / backend max 0.7-1.5 ms, multi-grid walls
     still drawn (luma 158.9), and softness edits invalidating/rebaking
     lightmaps. The test keeps the strict 60 FPS assertions for hardware GPUs
     and documented wider budgets only when `renderer.webgl.software` is true
     (SwiftShader CI is an accepted exception in AGENTS.md); the backend still
     never falls back to CPU and stays at 0.1-6 ms CPU submission.


279. **Camera graph effects run as an in-backend FBO post-process, and hidden
     graph previews skip camera-move refreshes.** The old viewport path copied
     the retained WebGL canvas into a 2D compatibility canvas (`willReadFrequently`)
     and uploaded it to a second WebGL context on every frame while a camera
     graph was active; combined with camera graph previews being CPU-evaluated
     and refreshed on every camera matrix change even when the Graph workbench
     was closed, a SwiftShader camera-view drag measured ~700 ms (and 1.25 s
     with preview capture) per frame. `scene-gl2`/`backend-webgl2` now accept a
     `cameraEffect: { shader, time, preview, previewWidth }` descriptor: the
     scene renders into an RGBA8+depth FBO, the camera graph fragment shader
     samples that texture and writes the canvas with blending/depth off, and
     only when `state.workbenchPanel === 'graph'` is a small 160 px preview read
     back via `blitFramebuffer`+`readPixels` (flipped to top-down) to feed the
     graph editor. When no HDRI sky is visible, the cached workspace-gradient
     canvas is uploaded once as `u_camera_bg` and the effect shader composites
     the scene over it before evaluating the graph, so viewport invert/grain
     match the old full-frame overlay (HDRI-visible frames keep the overlay
     fallback). `syncGraphPreviewContext` returns immediately when the Graph
     workbench is closed, so camera moves do not CPU-evaluate hidden previews.
     `compileCameraGraphShader` is cached per graph JSON in
     `state.cameraGraphShaderCache`; transparent output RGB is zeroed so the
     straight-alpha editor canvas does not composite a black plate, and
     `result.cameraEffectApplied` drives `cameraGraphBackendApplied` (overlay
     `#camera-effect-view` remains the fallback for CPU/WebGPU/fisheye or when a
     shader pack takes the early path). Measured: `tools/camera-perf-check.mjs`
     12 assertions reports `backendApplied: true`, `previewActive: false`,
     retained WebGL2 with no fallback, and a camera-view drag with camera-invert
     active at SwiftShader avg 53.9-59.8 ms / backend max 0.7-1.5 ms after the
     grid fix restored all walls (was ~700 ms/frame; the strict hardware
     average budget remains <=36 ms); camera-graph-check (29 assertions) still
     passes exports, preview capture, templates and persistence. A viewport
     Invert capture matched `255 - base` at orange/white/background sample
     pixels and kept the tiger upright (no horizontal/vertical FBO flip).


283. **Retained WebGL2 fisheye quads, held shadow rebakes and pending-frame
     retention keep a face-camera PNG scene at interactive rates.** A large
     transparent PNG with face-camera tracking exposed three compounding
     stalls. (a) Camera view fell back to the legacy CPU fisheye compositor
     (`glReason: fisheye`, frame 457.9 ms with composite 397.6 ms) because
     `scene-gl2.render` rejected non-mesh objects under a fisheye camera. The
     backend already renders six-face cube maps for meshes; textured quads now
     take the same path, and warp 0 (a rectilinear fisheye whose focal fits the
     short screen dimension in `engine/src/camera.js`) bypasses the cube map
     through the single perspective pass with equivalent horizontal FOV
     `tan(fovEff/2) = (width/min(width,height))*tan(fov/2)` (shader packs keep
     the six-face path at warp 0). Attached project (not committed): camera
     view 457.9 ms/fallback -> retained WebGL2 0.2-0.4 ms backend, 7 draws at
     warp 0 (43 face draws at warp 0.5); GPU vs CPU viewport MAE 0.00285 at
     warp 0 and 0.00066 at warp 0.5. (b) A face-camera billboard's occluder
     corners change with every camera move, so `shadows.key` invalidated all
     receiver lightmaps per drag frame (camera drag median 300.2 ms/avg
     286.9 ms, 121 bakes over 20 moves; orbit drag median 206.1 ms, 247 bakes).
     `ensureShadowLightmap` now holds the cached maps while `state.dragging`,
     `state.cameraInteracting`, a modal, or active Play/timeline/camera
     animation is running, and otherwise defers non-forced rebakes through an
     80 ms settle timer; `attachShadowLightmaps(..., { force: true })` keeps
     exports fresh. Orbit drag now median 16.7 ms/avg 15.8 ms with bakes flat
     during the drag and one settled rebake after release; camera drag on
     SwiftShader fill is median 30 ms/avg 48 ms, backend 0.2 ms (software
     budgets in `raster-shadow-check`/`camera-perf-check`; hardware budgets
     stay strict). (c) Switching Editor/Rendered or refreshing a PNG/material
     leaves a transient `pending` WebGL2 prepare result; `render()` used to
     fall through to a blocking 350-770 ms CPU frame. Once a GPU frame exists,
     `pending` now keeps the last retained frame and waits for
     `prepareGL2Scene` to request the next render; editor/rendered toggles stay
     at 0.2-0.4 ms with `glReason` clearing before the next snapshot. Related
     fixes: `scene-gl2.prepareObject` skips light objects (the null `doc`
     `viewBox` throw briefly forced fallback), raster resources identity-check
     the object instance (project ids restart and reused the previous
     project's texture, showing white PNG), and shadow alpha masks are
     max-pooled to <=512 px single-channel (~0.2 MB) so 128 px lightmap bakes
     avoid random reads across the decoded 21 MB RGBA buffer (initial 7-map
     bake ~266 ms vs ~289 ms). `tools/raster-shadow-check.mjs` (11 assertions)
     guards cutout shadows (44.0 opaque vs 197.2 transparent quadrant luma),
     retained fisheye Camera view (2 draws, <1 ms), full rotated billboard
     visibility in both retained WebGL2 and forced CPU (ratio 0.856; old crop
     rect 0.660), a retained WebGL2 fisheye export (43,264 red px), and
     face-camera drag freeze (4 -> 4 during -> 6 after release, ~31 ms avg /
     ~21 ms median on SwiftShader).
