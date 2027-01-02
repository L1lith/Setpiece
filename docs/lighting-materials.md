# World lighting, HDRI and materials

World settings popover, HDRI sky, the shared lighting model, and the generalized material graph v2 and composites.

## World settings: HDRI and lighting

The toolbar **World** button opens a popover that owns two optional parts of
the scene document (`world` in `scene.json`, normalized by
`engine/src/scene-schema.js`):

- **HDRI Environment**: an equirectangular `.hdr` (Radiance RGBE, flat or
  scanline RLE), `.exr` (OpenEXR scanline uncompressed/RLE/ZIPS/ZIP), or
  ordinary equirectangular PNG/JPEG/WebP image, stored as a normal project
  asset (`world.hdri.asset`). Controls: asset Clear, **Lighting intensity %**,
  **Background opacity %**, Rotation in degrees, Show HDRI background in
  Rendered, and HDRI lights the scene automatically. Lighting intensity and
  background opacity are independent: both default to 100%, accept values
  above 100%, and background opacity 0% hides the sky entirely while the HDRI
  still lights the world. Sub-100% background opacity blends the sky over the
  normal viewport gradient; above 100% brightens the cached sky before
  tonemapping. The environment is kept only as derived data
  (`worldEnvironment`, SH caches, background canvas); the document stores the
  asset reference and the authored controls. `hdri.lighting` switches only the
  automatic image-based lighting; material-graph **Environment (HDRI)** nodes
  still sample the same environment independently.
- **Lighting**: off by default, so Rendered mode is unlit and matches the
  source vectors exactly. When on it has Exposure, Ambient colour/intensity,
  HDRI light strength, Emitter strength, and a list of world lights. Add
  Directional, Point or Spot lights from the panel; each card edits enabled,
  name, type, colour, intensity, direction (`x/y/z` for directional and spot),
  position, target, range, cone angle, cone edge fade, **Shadow %** (shadow
  edge softness, 0% hard to 100% soft; stored as `shadowSoftness` 0..1,
  default 0.35), **Opacity %** (`opacity` 0..1, default 1; multiplies the
  light's diffuse/specular contribution, and for a shadow-only light its
  shadow opacity), **Quality** (per-light `shadowQuality` override:
  `inherit` default, `low`, `medium`, `high`, `ultra`) and **Shadows only**
  (`shadowOnly`, default false; casts the same shadow without illuminating,
  see below). The Lighting section also has a world **Shadow quality** select
  (`lighting.shadowQuality`, default `medium`). Up to eight world + emitter
  lights are packed into the shared uniform block. `window.__scene3d`
  exposes `worldState()`, `loadWorldHdriFromUrl()`, `setWorldLighting()`,
  `setWorldShadowQuality()`, `addWorldLight()`, `updateWorldLight()`,
  `removeWorldLight()` and `updateHdriSettings()` for checks and scripted
  setup.

### Light objects

The **+ Light** button places a first-class scene light object (`kind: 'light'`
in `doc.objects`). Three types are supported: **Point** (omni, position only),
**Spot** (position + direction + cone/penumbra) and **Directional** (direction
only). Its matrix places the light and its local **+Z** axis points where it
shines, exactly like a camera object's forward; new lights are aimed at the
scene centre with `lightAimMatrix`, and Rotation, G/R modal transforms or
`window.__scene3d.updateLight(id, { position, rotation, target })` control the
direction. The inspector edits Type, Color (swatch + hex), Brightness
(`intensity`), **Opacity** (slider + number 0-100% mapped to `opacity` 0..1,
default 100%; multiplies the light contribution and shadow-only shadow
opacity), Range for point/spot, Cone angle/penumbra for spot, **Softness**
(shadow edge, slider + number 0-100% mapped to `shadowSoftness` 0..1, default
0.35; 0% hard, 100% soft), **Quality** (per-light `shadowQuality`: inherit
world or low/medium/high/ultra), **Shadows only** (`shadowOnly`) and Enabled;
Scale/Opacity/Priority/Face-camera rows are hidden for lights. Placing a light
turns the Lighting master switch on so Rendered mode immediately shows it.

### Shadow-only lights

Both world lights and light objects have a **Shadows only** toggle
(`shadowOnly: true`; default false, persisted in `scene.json` and project
bundles). A shadow-only light contributes no direct diffuse or specular
radiance: unblocked surfaces and surfaces outside its cone/range stay at the
ambient/environment/other-light brightness. Its configured type, colour,
intensity, position/direction, range, cone/penumbra, shadow softness and shadow
geometry are still used by the shadow oracle. Where an occluder blocks it, the
blocked part of the direct diffuse/specular contribution the light *would* have
added is subtracted from the existing lighting factor (clamped at zero), so its
silhouette and soft penumbra appear as a dark shadow without adding light.
Colour/intensity/opacity therefore control the shadow's colour tint and
strength (a red shadow-only light removes red from the shadow, leaving a
cyan-tinted dark region; opacity 0 hides the shadow), and hard/soft settings
work as before; an unoccluded light changes nothing at all. CPU
(`evaluateLightingFactor`/`shadeSurface`) and retained WebGL2's shadow shader
implement the same per-light rule (`u_light_shadow_only[8]`, fragment
`v_direct[i] * mix(vis, vis - 1.0, mode)`), while unshadowed retained paths and
mesh shaders skip shadow-only lights via `lightingFactorSpec` so they never
illuminate. Shadow-only lights count toward the eight-light uniform cap and
still obey `enabled`. Limitations: shader packs use their own day/night sun
path rather than scene world/light-object lights; unshadowed mesh/voxel
receivers and the runtime path have no planar shadow maps, so there a
shadow-only light is simply inert (no illumination, no planar shadow).

### Light colour and opacity

Every light has `opacity` in 0..1 (default 1) alongside its RGB `color` and
`intensity`. `prepareLighting` premultiplies the linear colour by
`intensity * opacity`, so normal lights fade toward no contribution (opacity
50% halves diffuse and specular) and shadow-only lights cast a proportionally
weaker shadow. Colour changes tint the shadow-only subtraction channel-wise
whereas normal lights add their colour. The inspector exposes Color plus an
Opacity slider/number (`#light-opacity-range`, `#light-opacity`), and world
light cards expose Colour plus Opacity % (`[data-world-field="opacity"]`).
Light-object timeline Color/Brightness tracks remain separate; opacity and
shadow quality are authored shape properties.

### Shadow quality

Retained WebGL2 planar shadows are cached receiver lightmaps. World lighting's
**Shadow quality** select (`#world-shadow-quality`, stored as
`lighting.shadowQuality`) and each light's **Quality** select (world card
`[data-world-field="shadowQuality"]`, light inspector `#light-shadow-quality`,
stored per-light as `shadowQuality`) choose how much of that cache is baked:

| Level | Lightmap side | Receiver grid cap |
| --- | --- | --- |
| low | 64 px | 16 |
| medium (default) | 128 px | 32 |
| high | 256 px | 48 |
| ultra | 512 px | 64 |

A per-light value of `inherit` uses the world level; otherwise it resolves to
its own level. Because each receiver packs up to eight light channels into at
most two RGBA lightmaps, the receiver bakes at the strongest resolved level
among its active lights (so one High light raises the map even under world
Low, and a single Low override lowers a single-light scene under world Ultra).
The receiver mesh uses about one grid step per 10 world units clamped between
8 and the level's cap. Changing world or per-light quality changes the
lightmap/lighting cache key, debounces one settled rebake (80 ms) rather than
rebaking during drags, and updates textures in place; the cache is capped at
64 entries or 64 MB (ultra RGBA map with second light group is up to 2 MB) so
dense scenes evict oldest maps. Medium is the historical 128 px / 32-grid
setting, so default cost and 60+ FPS behavior are unchanged; high/ultra are
explicit one-time bake choices. The CPU compositor/export evaluates the exact
analytic oracle per pixel, so quality levels affect retained WebGL2 only;
unshadowed mesh/voxel receivers and the runtime have no planar lightmaps.

Editor-only overlay gizmos draw a light-coloured bulb/sun marker, a directional
arrow and a spot cone, and clicking the gizmo selects the light (also available
from the outliner as a `LIGHT` row with a matching swatch). Light objects are
excluded from visible scene entries and picking bounds; they are rendered as
lighting only. `engine/src/light-objects.js` normalizes the settings and builds
`prepareLighting` world-light specs (directional specs flip local +Z into the
surface-to-light convention). The editor (`collectSceneLightSpecs`),
`runtime/runtime.js` and `integrations/lilis/renderer.js` all pass these specs
as `extraLights`, so editor Rendered mode, image/video export, the static
runtime and Lili playback share the same colour, brightness and direction.

Light timeline tracks animate **Position**, **Rotation**, **Color** and
**Brightness** in ordinary object clips (`target` = light id). Hex colours
interpolate channel-wise (`#ff0000` → `#0000ff` gives `#800080` at the midpoint)
and the timeline graph shows their RGB channels; the side panel swaps the value
fields for a colour picker when Color is selected. Editing Color/Brightness (or
Position/Rotation) in the inspector while a timeline key is previewed writes a
key at the playhead. Animated clip exports sample every track target, so light
colour/brightness/pose tracks render in exported PNG sequences/video. Scripted
API: `addLight(options)`, `updateLight(id, patch)`, `removeLight(id)`,
`lightObjects()` and `lightingFrame()` on `window.__scene3d`.

New lights receive an automatic type name: **Point Light**, **Spot Light** or
**Sun Light** (Directional), numbered uniquely when another light already uses
that name (`Point Light 2`). Changing Type through the inspector or
`updateLight(id, { type })` renames auto-named lights to the matching default.
Renaming a light from the outliner or passing `updateLight(id, { name })`
marks it custom (`lightAutoName: false`), and later type changes leave that
custom name completely untouched; the flag persists in `scene.json`, while
older documents infer auto-naming from the default name pattern.

### HDRI sky

`engine/src/hdr.js` decodes Radiance RGBE and common scanline OpenEXR files
into linear float RGB, and exposes equirectangular bilinear sampling,
9-coefficient real spherical harmonics (raw radiance and Lambert-convolved
irradiance) and an ACES-tonemapped sRGB sky raster. OpenEXR decoding is
browser-safe (zlib through standard `DecompressionStream('deflate')`),
supports NONE/RLE/ZIPS/ZIP scanline blocks, HALF/FLOAT/UINT channels, RGB or Y,
dataWindow offsets and line ordering, and downsamples to the same 2048x1024
environment budget as bitmap HDRI. Tiled, deep, multipart, PIZ, PXR24, B44 and
DWA EXRs are rejected with a readable message; a RLE block that some writers
predict/reorder is detected by a plausibility check. `decodeHdrEnvironment`
handles both `.hdr` and `.exr`; the editor, runtime and Lili renderer use it
before the LDR bitmap fallback. The editor requests a 1024x512 canvas once per asset/rotation/intensity/
exposure and caches it in `state.worldCaches`; `drawHdriBackground` draws that
cached panorama with two tiled `drawImage` calls, so camera orbit only transforms
a cached bitmap. **The editor backdrop stays the neutral workspace gradient.** In
Rendered mode the sky is drawn underneath the artwork (the grid/page outlines
are hidden in Rendered) and in Rendered viewport exports (`background: viewport`); Editor mode and explicit
transparent/white/black exports never draw it. Rotating the HDRI shifts the
sampled direction and the cached sky together so environment lighting and the
visible sky agree.

### Lighting model

`engine/src/lighting.js` is the single model used by the CPU oracle, the
WebGL2 vertex/fragment shaders, the material graph compiler and export:

- ambient + HDRI spherical-harmonic irradiance + up to eight
  directional/point/spot lights; point/spot use inverse-square attenuation over
  `range`, spot uses `coneAngle`/`penumbra`; material emitters append point
  lights derived from the graph's Emission output and `emitterStrength`.
- diffuse Lambert + Blinn-Phong specular driven by roughness/metallic. The
  lighting factor is **not** clamped before multiplying the albedo, so a bright
  HDRI or key light raises a dark surface instead of washing it to white;
  exposure is applied at the end.
- Lighting is **two-sided on planar artwork**: `lightingFactor` flips the normal
  when `dot(N, V) < 0`, so a wall/floor/bed plane presents the face toward the
  viewer regardless of its local +Z orientation. A plane viewed from behind is
  therefore lit by lights on the viewer's side (and ignores lights behind it)
  rather than the old behavior where back faces were ambient-only or lit
  through the sheet; front-facing closed surfaces have `dot(N, V) > 0` and are
  unchanged.
- **Direct-light shadows** are evaluated in `engine/src/shadows.js` and
  applied by the CPU lighting oracle (`shadeSurface`/`evaluateLightingFactor`
  take optional `shadows` and `receiverId`). The legacy compositor and CPU
  exports build world-space occluder quads from flat SVG/raster/shape document
  rectangles and from every face of cube/extrusion `object.faces` (including
  faces culled from the camera, which still block light). Each contributing
  light runs a two-sided ray/parallelogram test. `shadowSoftness` (0..1,
  default 0.35) sweeps a cone with angular radius up to 25 degrees. At the
  occluder plane the cone cuts an ellipse — radius `t*tan(alpha)` across the
  incidence plane and `t*tan(alpha)/|cos incidence|` along the in-plane light
  projection — and the oracle evaluates how much of that ellipse lies inside
  the quad's two edge slabs using the exact circular-segment CDF with the
  ellipse support radius along each edge normal. This keeps a deterministic,
  noise-free penumbra that contact-hardens with occluder distance, prevents a
  grazing side plane from spiking past its corner, and still softens that
  grazing side's floor shadow instead of collapsing it to a hard stripe; 0
  reproduces the crisp hard ray test. A partly blocked light scales
  its diffuse and specular contribution by the visible fraction, while ambient
  and HDRI environment light remain. A receiver skips its own quad id so a
  plane never self-shadows, but other faces of a closed cube/extrusion still
  occlude it. The ray origin steps toward the light by a length-scaled bias.
  The legacy raster cache key includes the shadow quad signature and each
  light's `shadowSoftness`, so moving/hiding an occluder or dragging the
  Softness control invalidates cached receiver canvases and retained shadow
  lightmaps. Retained WebGL2 flat planar receivers now bake the same analytic
  visibility into a cached 128 px receiver lightmap (up to 4 lights per RGBA
  map, a second map for 5-8 lights) and sample it per fragment, while per-light
  diffuse/specular remains vertex-evaluated on an adaptively tessellated
  receiver quad (8-32 segments). This keeps the attached jail-cell scene (not
  committed) on retained WebGL2 with its soft bed shadow on the floor; setting
  both lights to 0% makes the edge hard again. Volumetric voxel shadows remain
  the separate ray-tracing pass. Project-loaded raster objects keep their
  decoded pixels and image decoder, so they stay on retained WebGL2 and their
  cutout shadows sample a compact max-pooled alpha mask (<=512 px side, ~0.2 MB
  instead of random reads from a 21 MB RGBA buffer): a numeric alpha coverage
  value plus a five-tap cross around the soft cone centre instead of casting
  the full rectangle. Because a face-camera billboard changes its occluder
  corners with every camera move, lightmap rebakes are deferred while dragging,
  a transform modal, Play/timeline/camera animation is active, and otherwise
  settled after 80 ms; releasing the interaction or the timer performs one
  fresh rebake (exports force fresh maps). SVG vector artwork still uses its
  document rectangle and mesh/voxel/extrusion-side receivers, parts/padded
  scenes, transparent intersecting planes and the runtime still lack a
  retained planar shadow path.
- Lighting math uses a gamma-2 approximation (`c*c` decode, `sqrt` encode)
  consistently in CPU and GPU. Exact sRGB `pow` per channel measured 26 FPS on
  SwiftShader; sqrt/c*c keeps lit retained frames at 59-60 FPS and makes CPU
  and GPU agree closely.
- Retained WebGL2 has **separate unlit and lit programs**. Unlit uses the
  original shader unchanged (source vectors stay exact and fast). Lit quads and
  meshes evaluate `lightingFactor` in the **vertex shader** (tiny vertex counts)
  and perform only `sqrt(texture^2 * v_light + emission^2)` in the fragment
  shader. Per-fragment lighting was 29 FPS on SwiftShader for the 1280x800 logo;
  vertex lighting measured 60 FPS. Quads use the model's +Z normal flipped
  toward the camera when it points away (two-sided artwork), meshes use vertex
  normals with the same viewer-facing flip (voxel/extrusion/map-material paths
  all work).
- Non-displaced flat graph materials on shape objects now stay on retained
  WebGL2 as a single unlit material-texture quad (the graph preview already
  bakes its lighting; the CPU path skips shading for graph objects too), and
  opaque non-parallel planar quads resolve in the retained depth buffer instead
  of forcing the CPU fallback. Displaced surfaces, cube/SVG graph materials,
  transparent intersecting planes and other CPU-only effects keep the legacy
  compositor; `shadeCanvasPlane` ray-casts each visible pixel onto the entry
  plane and applies the same CPU oracle. CPU vs retained lit rendering measured
  2.23 % of pixels changed, mean 7.76 levels on the logo probe; the retained
  lightmap path matched the CPU shadow oracle at the sampled lit/shadow/blocker
  pixels (207.7/58.0/226.4).
- WebGPU retained has no lit shader; when lighting is enabled an Auto/WebGPU
  editor session falls back to the lit retained WebGL2 path. CPU mode, the
  scene editor, image export, `runtime/runtime.js` and the Lili renderer plugin
  all consume the same prepared lighting data.

World snapshots/undo include `world`; HDRI asset bytes enter the project
manifest/files and load back before the live scene is replaced. `world-check`
measures: Editor/HDRI-hidden equality 0 px; Rendered HDRI background 98.92 % of
a background patch changed; rotation pans 98.86 %; lighting changes 157,415 px
(mean 37.1); direction changes 157,454 px (mean 66); disabling lighting restores
0 px difference; automatic HDRI lighting changes 157,465 px (mean 82.8);
emitter strength 4 vs 0 changes 37,982 px; Rendered viewport export includes the
HDRI (100 % of the background patch vs Editor export); runtime lit vs unlit
changes 84,955 px; continuous rendering measured 60 editor / 60 Rendered HDRI /
59 lit FPS.

## Material graph v2: generalized outputs and composites

The original graph exposed one task-shaped Surface wave/Water surface node and
a Material output with only Color, Alpha and Height. It is now a small general
catalogue (`app/graph/nodes.js`) over generalized primitives:

- Inputs: Texture coordinates, Surface position, Surface normal, Environment
  (HDRI) (Radiance/Irradiance outputs), Time, Value, Object property, Color,
  Vector.
- Patterns: Perlin noise (1-4 dimensions, Scale/Detail sockets and controls),
  Voronoi, Voronoi edges, Checker, Linear gradient.
- Math/colour/vector: Math (add/subtract/multiply/divide/min/max/pow/mod/sin/
  cos/abs/sqrt/floor/fract/clamp), Map range (all bounds sockets), Mix value,
  Vector math (add/subtract/multiply/divide/cross/dot/normalize/scale), Color
  ramp, Mix color, Brightness/contrast, Hue/saturation, Invert, Combine vector,
  Split vector, Vector to color.
- Shader closures: **Principled BSDF** (Base Color, Metallic, Roughness, IOR,
  Alpha, Normal, Emission Color/Strength, Specular IOR Level, Coat Weight/
  Roughness, Sheen Weight/Roughness/Tint, Transmission Weight), **Diffuse
  BSDF**, **Glossy BSDF**, **Glass BSDF**, **Translucent BSDF**, **Transparent
  BSDF**, **Emission**, **Mix Shader** and **Add Shader**. Each closure emits a
  `shader` socket wired into Material output **Surface**; the compiler expands
  it into the same surface-lighting inputs as the socket graph. Explicit wires
  on Material output Alpha/Emission/Roughness/Metallic/Normal override the
  closure values; Offset remains independent. Principled maps Base Color,
  Metallic, Roughness, Normal, Emission and Alpha directly; IOR/Specular scale
  the existing Blinn-Phong highlight through `lightingFactorSpec`/
  `surfaceLightingSpec`, Coat blends toward Coat Roughness and adds highlight,
  Sheen adds a view-rim term, and Transmission reduces alpha (`1 - 0.65*w`).
  These are deterministic approximations of the full BSDF: there is no
  microfacet multiple-scatter, true refraction/IOR bending, subsurface or clear
  coat normal layer.
- Accompanying shader utilities: **Fresnel** (IOR + Normal → Factor),
  **Layer Weight** (Blend + Normal → Facing/Fresnel), **Geometry** (Position,
  Normal, Incoming, Backfacing, Random Per Island), **Texture Coordinate**
  (Generated/Normal/UV/Object), **Mapping** (scale, XYZ-degree rotation,
  location), **Bump** (height finite-difference normal perturbation with
  Strength/Distance), **Normal Map** (tangent-space colour decode with
  Strength/Base Normal), and **Blackbody** (1000-40000 K to colour). Bump and
  Normal Map share the generated surface tangent basis from `u_surface_matrix`;
  CPU and GLSL evaluate the same formulas (64x64 preview parity MAE ≤0.3,
  max channel delta ≤2 in `shader-nodes-check`). Shader closures cannot yet be
  wrapped into composites (the Group action is disabled while a shader node is
  selected).
- Material output sockets: **Surface** (colour or shader), **Alpha**,
  **Emission** (colour), **Offset** (vec3, normalized local object extents; zero
  = unchanged, ±1 = one primitive extent along that local axis), **Normal**,
  **Roughness** and **Metallic**. The old scalar `height` input exists only when loading an
  old document (hidden legacy socket; scalar height maps to `(v-0.5)*2` on
  Offset Z), so existing scenes still render. There is no Height button in the
  new output node. Offset is compiled to a vec3 GLSL expression and consumed by
  the displaced-surface mesh; X/Y/Z are all evaluated (tested exactly).
- Emission drives both the emissive surface colour and a world point emitter
  from the graph's average Emission sample; the object's own graph preview
  excludes its own emitter to avoid feedback. An Environment node samples the
  world HDRI regardless of the automatic-lighting toggle, so HDRI light can be
  shaped by nodes (tested via `env-glow` + an emissive plane).

### Composite nodes

Task-shaped wrappers are now ordinary editable subgraphs: `Surface Wave`
(crossing sine waves built from Math/Combine/Split primitives; outputs Height
and Offset) and `Water Surface` (flowing noise/colour built from Noise, Map
range, Mix color and Math primitives). Each definition stores only
generalized primitives plus explicit `inputFloat/inputVector/inputColor` and
`outputFloat/outputVector/outputColor` port nodes. The old `wave` and `water`
primitive kinds are hidden legacy evaluators for old projects only.

- **Add menu → Composites** lists built-ins and document composites plus
  **New composite (empty)**. Creating one adds a wrapper over an editable
  input→output subgraph.
- **Group** wraps selected primitive nodes into a new composite: boundary
  connections become typed input/output ports, internal nodes/connections move
  into the definition, and external wires reconnect to the wrapper. Material
  output and existing composite wrapper nodes are excluded so nesting stays
  explicit rather than silently unsupported.
- **Edit composite** (toolbar button, node Edit button, or double-click on a
  composite node) opens its primitive subgraph with a `Material graph / Name`
  breadcrumb and Back button. Primitive Input/Output port nodes are available
  in the Add menu while editing; editing a built-in stores an override in
  `graph.composites` on the document, serialized with the object graph and
  preserved by scene snapshots/projects. Templates use composites but contain
  no legacy wave/water nodes. `Cartoon Water Simulator` drives its top-surface
  displacement through `Surface Wave.offset → Material output.Offset`;
  `Environment Glow` uses `Environment (HDRI)` to produce emission.
- Graph previews compile with `compileGraphOutputs`/`compileGraphShader` and
  receive a lighting/surface context from the target object; CPU fallback uses
  the same evaluator/composite expansion. `world-check` pins the Surface Wave
  expansion to the closed-form primitive formula, composite editing/override,
  grouping, empty-composite creation and snapshot persistence.
