# Runtime, Play, Lili, animation and game invariants

Numbered invariants for the retained runtime, fixed-step simulation, deterministic collision, Lili adapters and conventions, animation sampling, state machines, camera clips, attachments, input/easing, reveal shots, timeline events, video export and the browser demo.

Original invariant numbers are preserved. Search by number, for example `rg "^103\\. " docs/invariants`.

102. **The runtime frame loop must not touch vector data.** `runtime/runtime.js`
     bakes SVG once at load, uploads textures, and draws retained quads. Camera
     movement only changes uniforms. Any future runtime feature that reparses
     SVG, calls `renderFrame`, reads the WebGL surface, or allocates per-frame
     canvases has moved the CPU cost back into the game loop and is not
     acceptable.

133. **One fixed-step simulation serves editor Play and the exported Lili
     game.** `runtime/game.js` owns `createGame({ scene, input, seed })` with
     `stepFixed()`, `renderState(alpha)`, entity collision, trigger actions,
     animation tracks and state machines; it never reads wall-clock time in
     `stepFixed` and clamps frame deltas. `app/editor/play-controller.js`
     drives the same game through a fixed 60 Hz accumulator and render
     interpolation, and `integrations/lilis/physics-3d.js` wraps the same
     `engine/src/collision.js` world on Lili's plugin contract (delta in
     milliseconds). Stopping Play restores the authored view and never mutates
     the document; previews and exports overlay render maps, not saved
     matrices.

134. **Collision is pure, deterministic and shared; the Lili plugin is only a
     bridge.** `engine/src/collision.js` implements box, capsule, plane and
     voxel-grid shapes with axis-separated movement, step-up retries, gravity,
     grounded state, triggers and queued collision events. The Lili plugin
     converts entities to world bodies, writes back only changed components
     (Jabr warns on redundant writes), preserves `voxelObjectId` on collider
     specs, and collects `entity.voxel` volumes into the physics world. The
     runtime game and the Lili plugin both land the same actor on the same
     voxel top (y=16 in `collision-check`/`voxel-check`).

135. **Lili's stock 2D conventions are not the 3D core.** Setpiece's 3D
     integration lives only in `integrations/lilis/`: `createSetpiecePlugin`
     (WebGL2 retained renderer reading entity x/y/z, rotation, visibility,
     animation and renderPriority), `createSetpiecePhysicsPlugin`,
     `createSetpieceLevel(s)` (player stays on the root list across level
     swaps), `coordinates.js`, `game-api.js` and the exported project
     template. `lilis-engine` is pinned to 1.1.6; exported projects include
     the ESMV license notice, `fs`/`util` shims for Jabr, and work around the
     1.1.6 getPlugins/removePlugin/level-loader quirks without editing Lili.
     Editor Play and the exported project render the same frame at the same
     simulated time (SSIM 0.9989, MAE 0.12 after the V-flip fix in item 113;
     residual 1 px antialiasing edges).

136. **Animation sampling puts easing on the outgoing key and clamps scrub
     wrap.** `sampleTrack` uses `a.easing || b.easing`, so a `step` key holds
     until the next key; `sampleClip` loops or clamps; `blendSamples` blends
     poses for transitions. Previewing a clip at its exact duration clamps to
     `duration - 1e-6`, otherwise a looping clip wraps to frame 0 and the
     preview looks unchanged. Transform tracks are offsets/scale factors
     composed onto the authored matrix; part tracks key `target|part`; the
     display override chain is export → preview → playback → authored matrix.

137. **State machines are data and the renderer ticks them, not the timeline.**
     `engine/src/state-machine.js` is pure: bool/number/trigger parameters,
     condition evaluation, transitions with blend times, trigger consumption
     and `snapshot()`. `runtime/game.js` feeds `speed`, `grounded`, `moving`,
     `jumping` per fixed step; the editor Play panel and Lili renderer call the
     same evaluator. A graph edit or clip change never mutates another object's
     machine.

139. **Animation export is deterministic and reuses the still compositor.**
     `exportAnimatedScene` steps the same fixed-step game (Play motion) or
     samples one clip at `fps` and sets an exclusive `state.exportOverride` for
     each frame; the override is always cleared in `finally` and never mutates
     authored matrices. A 3 s clip at 10 fps produces 30 PNGs in a ZIP; frame 0
     equals the still export (MAE 0), repeated exports are byte-identical, and
     a Play export matches the editor Play crop at the same simulated time
     (MAE 0.70, residual 1 px edges). Export renders at the requested output
     size and preserves the same scene order as the viewport.

140. **WebCodecs video is a secure-context path; PNG ZIP is the portable
     fallback.** `VideoEncoder` exists on `http://localhost`/HTTPS in Chromium
     and is undefined on `http://viewer.local`; the export dialog reports the
     missing capability and points at `tools/video-encode.mjs`. The WebM muxer
     writes VP9/VP8 SimpleBlocks with millisecond cluster timestamps from
     microsecond chunks; Chromium decodes the result as 128x72 at 3 s for a
     3 s 10 fps clip. The external encoder unpacks the ZIP deterministically,
     invokes ffmpeg when installed, and otherwise prints the exact command.

147. **A browser-testable demo is a real scene document, loaded by URL.**
     `demos/slice/scene.json` plus `assets/hero.svg` is the Milestone A slice:
     a checker-material floor, an SVG cut-out character (`Pip`, part tracks on
     `arm`/`head`, camera-facing billboard), idle/walk/jump clips and a state
     machine, a voxel railing with voxel-grid collision, an invisible wall, a
     loading-zone trigger that swaps levels, and a return trigger. The active
     camera is attached behind Pip (`player-camera` attachment, local
     `[0,70,210]`, look-at local point `[0,4,0]`, position lag 0.03 s, rotation
     lag 0.22 s) so Play opens as a third-person follow camera. The editor
     accepts `?demo=<name>`
     (loads `/demos/<name>/scene.json`) and `?scene=<url>`, skips last-project
     restore for an explicit demo, and `?play=1` starts Play after the backend
     settles; `tools/serve.mjs` exposes `/demo` and `/play` redirects for the
     slice. Demo URLs pin WebGL2/Editor and skip the deferred Auto benchmark so
     startup cannot interrupt Play with benchmark frames.
     `window.__demoSceneReady`, `__demoPlayReady` and `__demoSceneError` report
     startup state; `tools/demo-check.mjs` verifies the Node fixed-step path
     (settle, railing block, jump, level swap and return), both browser URLs,
     and that Play's FPS meter reads at least 30 FPS (currently 59-60 FPS in
     headless SwiftShader).

158. **State changes interpolate automatically, with an adjustable default and
     per-transition blend times.** A state machine normalizes a `defaultBlend`
     (default 0.2 s); a transition that omits `blend` inherits it, and runtime
     `createStateMachine` uses `transition.blend ?? machine.defaultBlend` when
     switching states. `blendSamples` now fades properties that exist in only
     one clip toward their neutral value (position/rotation 0, scale 1, opacity
     1) instead of sticking at the outgoing value and snapping when the blend
     ends. The Timeline preview plays the selected clip continuously (opening
     Timeline auto-pauses Play and starts playback; the Preview button toggles
     it; graph key selection, scrubbing, value editing and Add/Delete key pause
     it). Clicking a state while the preview is playing starts a smoothstep
     blend from the current clip/time into the target state's clip over the
     transition's blend time (pair transition, else `defaultBlend`), then loops
     the target clip; a finished non-looping clip restarts from 0 when played
     again. `advanceTimelinePreview(dt)` steps the same logic deterministically
     for tests. While Play is paused with Timeline open the preview overrides
     the frozen playback pose; starting Play removes the preview so the
     simulation pose wins. The Timeline state area is two columns: states and
     default settings on the left, transitions on the right with a numeric
     blend field per transition plus the machine's default blend; both edit
     with one history entry and survive `scene.json`.

159. **The slice animations are deliberately distinguishable in world space.**
     Idle/walk/jump used to differ by only 2-4 art units while the graph showed
     larger relative curves, so switching states looked static. `hero.svg`
     splits the legs into `leg-left`/`leg-right` parts; idle bobs 4 units with a
     3 degree lean and arm wave, walk bounces 10 units, swings the arm through
     16 units and alternates the legs with a +/-7 degree lean, and jump squashes
     to 1.28 x 0.72 then stretches to 0.82 x 1.25 with the arm and legs tucked.
     `previewTimelineState` without an explicit time advances a zero playhead to
     `timelineRepresentativeTime` — the non-zero keyframe with the largest
     numeric deviation from t=0 — so even a paused state pill shows a
     characteristic pose (demo: idle 0.6 s, walk 0.15 s, jump 0.3 s). The demo
     transitions use 0.18-0.25 s blends and a 0.2 s default.
     `demo-check` asserts the three representative poses differ, that a live
     jump->idle preview transition has the authored 0.22 s duration and
     half-blend midpoint, that paused-Play transitions honour walk->jump 0.18 s,
     and that the transition/default blend controls write back to the machine.

185. **Runtime and Lili plugins consume the same world lighting contract.**
     `runtime/runtime.js` reads the migrated `world` section, loads the HDRI
     manifest asset (Radiance or bitmap) before first render, computes SH once,
     prepares lighting per frame and passes `lighting` + `cameraPos` to the
     WebGL2 backend; `integrations/lilis/renderer.js` does the same for the
     exported game plugin. `integrations/lilis/project-files.js` vendors
     `engine/src/hdr.js` and `engine/src/lighting.js` alongside the runtime
     backend. `world-check`'s runtime lit scene reports `lightingActive` and
     `hdriLoaded` and differs from the unlit twin by 84,955 px; the Lili export
     (56 files) builds and runs with the new modules. Runtime/Lili do not draw
     the HDRI background and still fall back to unlit when lighting is off.

188. **Camera animations are deterministic clip data sampled by one pure
     evaluator in editor preview, Play, export and Lili.** `cameraAnimations`
     clips bind to a camera id with duration/loop and keyed position, rotation,
     target (look-at override), fov, warp and orthoHeight tracks over the
     existing easing model. `engine/src/camera-animation.js` samples without
     mutating the base record; loop wraps, one-shot clamps and reports finished.
     Editor preview scrubs/plays through a non-destructive camera override and
     exits preview on authored camera edits; Capture key writes all five
     channels at the playhead. Selecting a camera switches the Timeline to
     camera mode (camera clip list, camera channels, tracks/graph/Delete key)
     and its Add key creates/appends the camera key from the seeded/edited
     pose instead of doing nothing; camera clips are scoped to the selected
     camera so switching cameras never silently edits another camera's clip. `runtime/game.js` advances animations on the
     fixed clock inside fixed steps, renderState interpolates the camera, and
     trigger actions + the public game API add `setCamera`,
     `playCameraAnimation` and `stopCameraAnimation`. Editor Play renders
     through the runtime camera only when the active camera differs or a clip
     is active, so camera navigation during unclipped Play still works;
     authored cameras are never mutated and Stop restores the saved view.
     `camera-animation-check` covers 95 assertions, including runtime trigger
     ordering, one-shot hold, deterministic Play snapshots, and Lili renderer
     camera switching/playback; pixel diffs: camera switch 115,935 px (17.62 %),
     animation mid 70,763 px (10.75 %), animation end 104,372 px (15.86 %),
     Play camera switch 114,514 px (17.40 %).

193. **Attachments are scene document data resolved by one shared deterministic
     solver.** The schema gained the optional `attachments` section (13 optional
     sections total with `input` and `cameraShots`): `{ id, name, enabled, child:{kind,id,anchor},
     parent:{kind,id,anchor}, local:{position,rotation,scale},
     follow:{positionLag,rotationLag,lookAt:{localPoint}} }`, where child and
     parent each reference an object or camera id. `engine/src/attachments.js`
     is zero-dependency and pure: it resolves a topological parent-first order,
     skips disabled/invalid entries and cycles, composes
     `parentWorld * local`, supports a parent-space look-at orientation, and
     returns resolved matrices plus follow state. `parent-local` conversion
     uses `inverse(parentWorld) * childWorld`, so detaching can preserve the
     child's exact world pose. Editor state/history/load/new-project/delete all
     carry attachments; `attachTarget(child, parent, options)`,
     `detachTarget(child, {keepWorld})`, `updateAttachment(child, patch)` and
     `attachments()`/`attachmentState()` are exposed on `window.__scene3d`.
     Editor Play and the scene editor resolve attached objects/cameras through
     the same solver for display/picking/framing, while Play and Lili read the
     runtime-solved matrices (no double application). The runtime resolves
     attachments after physics, updates the character heading in the shared
     collision core (`rotation.y = atan2(-inputX, -inputZ)` degrees, local -Z
     front), and includes follow state in snapshots so equal-input runs are
     bit-identical. Lili's renderer resolves the same attachments (seeded from
     the authored scene before level entities load), its physics plugin writes
     the heading back through Lili entity rotation, and `attachments.js` is in
     `SETPIECE_VENDOR_FILES`. Editor inspector rows author parent, offset
     position/rotation/scale, position/rotation lag, look-at local point and
     Detach; G/R/S and inspector edits on an attached child update the
     attachment local offset instead of its authored fallback matrix, and
     cancel/undo restore it. Cycle creation is rejected. First-pass anchors are
     object/camera roots (`anchor: "root"`); named SVG part attach points are
     reserved by the schema for a later pass. `attachment-check` has 59
     assertions covering schema normalization, rigid/lookAt/topological/cycle
     math, parent-local round-trips, editor UI/API/modal/detach/undo/scene.json,
     editor Play, runtime determinism/dynamic `setAttachments`, and the demo.

194. **Follow lag smooths the parent's translation and rotation independently,
     then composes the local rig; position responds near-instantly while the
     orbit yaw lags without losing the subject.** Each fixed step decomposes the
     parent matrix, smooths its position with `1 - exp(-dt / positionLag)` and
     its rotation quaternion with `1 - exp(-dt / rotationLag)` (slerp, shortest
     path), and composes the local offset/look-at against that effective parent.
     This is why a third-person camera tracks player translation immediately
     but swings its orbit around the player with delay, keeping the player
     framed: smoothing the already-composed eye/rotation separately snapped the
     eye to the new side while the aim still pointed away and threw the player
     off-screen. First state snaps to the authored pose (`dt = 0`) so Play does
     not fly in; smoothing state lives only in runtime/Play, never scene.json.
     The parent-follow mode is measured in `attachment-check` on a custom
     runtime scene after a 100-unit/90° parent jump: 0.1 s position residual
     3.567 units (~96 % caught) while rotation residual is 57.13° (~36 %
     turned); after ~1.1 s residuals are 0.106 units / 0.61°. Runtime camera aim
     dot stays 0.9999 during the lag and early eye z stays 176.37 on the old
     side before settling. The slice demo now uses the locked-direction camera
     rig instead (invariant 196) so movement stays camera-relative under a
     fixed view; its attached boom still keeps the player framed (aim dot 0.9999,
     boom 220.15 units). Editor Play and the Lili exported project produce
     identical attached camera matrices (clamped <1e-3) and Lili frame parity
     SSIM 0.9991 / MAE 0.1281. Explicit camera animation still overrides an
     attached camera while running; attachment state resumes when the clip
     stops. Destroying Play restores the authored camera/view and leaves
     attachment data intact.

196. **Input actions are one plain snapshot; movement is resolved in an authored
     frame; Lux-Pad lives behind a browser adapter and a locked camera turns only
     on an explicit action.** `engine/src/input.js` normalizes the optional
     `input` section (`movementFrame: world|camera|character`, actions and
     keyboard/controller bindings) and merges keyboard held state with
     controller actions into semantic `{x right, y forward}`/boolean values; Lux
     y-down is inverted. `movementFromActions` resolves world axes, camera ground
     basis or character facing; diagonals clamp to length 1. `input-check` has 52
     assertions: W+D normalizes to `(0.707,0.707)`, camera-frame up/back maps to
     forward/opposite, character-facing follows entity yaw, and a synthetic
     standard Xbox gamepad through the vendored Lux-Pad 0.2.0 bundle reads left
     stick `(0.8,-0.6 -> x 0.8, y -0.6)`, A -> jump, RB -> rotateCamera, applies
     the 0.12 radial deadzone (0.03/0.02 noise -> 0), saves/resets a profile,
     and merges with keyboard. `app/input/lux-pad-input.js` is the only editor
     code touching Gamepads; it samples once per rAF and passes only
     `input.padActions`; `runtime/game.js` never sees a Gamepad. Exported Lili
     projects vendor the adapter + Lux-Pad bundle + notices, declare
     `lux-pad@0.2.0`, and sample it in a priority-20 input plugin.
     Attachments gain `follow.rotationMode: 'parent'|'locked'`; in locked mode
     the solver smooths only parent translation (positionLag) and uses a runtime
     locked yaw for offset/look-at, so player turning does not spin the camera.
     `engine/src/camera-rig.js` holds the deterministic toggle/cycle state:
     this engine's camera matrix has local +X = screen right and +Z = look
     direction (`lookAt x = up × forward`), so for a -Z-facing camera screen
     right is world -X. `movementBasisFromYaw(0).right = [-1,0,0]`; the earlier
     `forward × up` order mirrored A/D and was corrected. A visual right turn
     is `baseYaw + stepDegrees` (looking -Z turns to world -X, the old screen
     right); logical movement switches immediately while visual yaw eases with
     smoothstep over `transition` seconds (0.16 s demo: +20.87° after 3 steps,
     exactly +90° settled). Input lock, Play and Lili share the same action
     snapshot and rig state. `Demo` authors `movementFrame:'camera'`,
     move=leftStick+WASD/arrows, jump=A+Space, rotateCamera=RB+E, 90° toggle;
     `E` turns to the world -X view and back without moving the player, `W`
     then moves -X (the new forward), `S` moves toward the camera (+X side).
     The camera never follows player facing; rotationLag applies only to parent
     follow mode (default).

197. **One easing registry drives every keyed animation and transition; timeline
     segments show their timing glyph and duplicate-time keys stack as an instant
     change.** `engine/src/easing.js` preserves legacy `linear/step/easeIn/
     easeOut/easeInOut` bit-identically while adding 34 standard presets
     (sine/quad/cubic/quart/quint/expo/circ/back/elastic/bounce in/out/inOut),
     deterministic `cubic-bezier(x1,y1,x2,y2)` and `steps(count,start|end)`.
     Object/part tracks, camera tracks, camera shots and state-machine blends all
     call `evaluateEasing`; legacy strings, new presets and object specs
     round-trip through scene.json. Reference `cubic-bezier(.4,0,.2,1)` at 0.5 =
     0.775561; steps/specs/curves/clamps are covered by `easing-check` (29
     assertions). Timeline graph lines sample the actual easing and draw a
     per-segment mini timing glyph (color-coded by kind) at segment midpoints so
     timing is visible even for constant or stepped values. Selecting a key
     opens Easing + curve preview in the side panel: preset select, editable
     cubic-bezier handles, steps count/start-end; edits are one undo step.
     Duplicate-time keys draw a vertical instant connector and stack their
     diamonds ±6 px vertically; `timelineGraphLayout()` reports
     `easingSegments` and `instantKeys`. Runtime and Lili state-machine blends
     consume the transition's easing (exposed as `stateMachineBlendWeight`);
     camera shot enter/exit use the same registry.

198. **Reveal camera shots are a deterministic enter -> play -> exit controller
     that returns to the default camera's live pose, and the editor previews them
     through the same path.** `cameraShots` is the optional scene section
     (`cameraId`, `animationId`, `enter/exit {duration,easing}`, `play
     {start,speed,loop,duration}`, optional `returnTo`, `lockInput`).
     `engine/src/camera-shot.js` blends camera poses with quaternion slerp (no
     Euler flips), samples the reveal camera's clip, captures its exact ending
     pose, then glides to `defaultPose` evaluated every fixed step (so an
     attached/moving default camera is met where it is); starting another shot
     or calling stop begins from the currently presented pose. Camera-shot
     input lock freezes actions in `runtime/game.js` and the Lili physics plugin
     while still advancing camera state. Stage triggers, timeline events and
     public APIs expose `playCameraShot`/`stopCameraShot`; renderer/game API
     events report start/phase/end (cameraShotStart, Phase, End). Editor camera
     inspector's Reveal shot block creates/edits shots (animation, enter/exit
     duration+easing, return target, lock input) and Preview runs a deterministic
     non-destructive viewport preview (`previewCameraShot(...,{auto:false})` +
     `advanceCameraShotPreview`). `camera-shot-check` (35 assertions) verifies
     schema fallbacks, enter midpoint easing, clip sampling (mid-play eye
     [1.96,116.26,191.87]), live default return, interruption/stop, lock input,
     deterministic snapshots, inspector authoring/undo/scene.json, preview
     phases/restored view mode and Play trigger execution. Lili exports vendor
     `camera-shot.js`; an exported Lili renderer plays the same reveal shot in
     fixed steps and matches editor Play camera matrices (<1e-2) while
     preserving frame parity SSIM 0.9991 / MAE 0.1281.

199. **Timeline events fire on fixed-step clip crossings, survive loop wraps
     deterministically, and sequential zero-gap events stack with an instant
     connector.** Animation and camera clips carry optional `events`:
     `{id,name,time,duration,action,endAction?}`. `engine/src/timeline-events.js`
     fires point/start crossings in `(previous, next]` (t=0 included on clip
     start/restart), splits loop wraps into `[prev,duration]` then `[0,next]`,
     emits endAction when an interval end is crossed, and sorts candidates by
     (time, list order, start-before-end). Trackers are keyed by clip
     playback session or machine state epoch so restarts/loops fire again while
     equal-input runs stay bit-identical; runtime snapshots retain the last 64
     fired events. Actions reuse the trigger executor (emit, camera shots,
     camera animations, level/spawn, animation parameter/trigger) in editor
     Play, Lili renderer + game API, and runtime. Timeline shows an Events lane
     above value tracks: blocks are assigned greedy rows, so overlapping or
     touching events stack vertically (an event ending exactly when the next
     starts is placed in the next row) and an orange diamond connector marks the
     instant handoff; dragging an event near another's end/start snaps to an
     exact handoff. Duplicate-time keys use the same instant-marker rule.
     Side-panel controls add/delete/edit name/time/duration/action, are
     undoable and serialize to scene.json; layout reports `eventBlocks` and
     `instantEventPairs`. `timeline-event-check` (29 assertions) covers
     normalization/clamping/round-trip, point/interval/end/loop-wrap ordering,
     once-per-loop firing, runtime action dispatch (camera shot, animation
     parameter, emit), restart sessions, event lane stacking (rows 0/1, y 28/48,
     instant pair A->B at x 114), drag-snap to 0.8 forming B->D, UI edit/undo,
     add/delete and scene.json round-trip. `lilis-check` verifies a walk-clip
     event fires in both editor Play and the exported Lili game.
