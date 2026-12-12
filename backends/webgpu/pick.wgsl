// Click-time object ID pass.
//
// Objects are drawn in the editor's compositor order with their sampled alpha
// tested against the same 8/255 threshold pickAt() uses. The winning ID is read
// back from one pixel, so click-through transparency keeps working in WebGPU
// mode without keeping a CPU raster of every object.

struct FrameUniforms {
  view: mat4x4<f32>,
  viewport: vec2<f32>,
  focal: f32,
  orthoScale: f32,
  ortho: u32,
  near: f32,
  far: f32,
  pad0: u32,
  flipY: u32,
};

struct PickObjectUniforms {
  model: mat4x4<f32>,
  opacity: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

struct PickId {
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> object: PickObjectUniforms;
@group(1) @binding(1) var source: texture_2d<f32>;
@group(1) @binding(2) var sourceSampler: sampler;
@group(1) @binding(3) var<uniform> pick: PickId;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> VertexOutput {
  var positions = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0));
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0), vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 0.0));

  let p = positions[index];
  let view = frame.view * object.model * vec4<f32>(p, 0.0, 1.0);
  var output: VertexOutput;
  let uv = uvs[index];
  output.uv = vec2<f32>(uv.x, select(uv.y, 1.0 - uv.y, frame.flipY == 1u));
  if (view.z < frame.near) {
    output.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return output;
  }
  let depth = (view.z - frame.near) / max(frame.far - frame.near, 1e-6) * 2.0 - 1.0;
  if (frame.ortho == 1u) {
    output.position = vec4<f32>(
      view.x * 2.0 * frame.orthoScale / frame.viewport.x,
      view.y * 2.0 * frame.orthoScale / frame.viewport.y,
      depth * 0.5 + 0.5,
      1.0);
  } else {
    output.position = vec4<f32>(
      view.x * 2.0 * frame.focal / frame.viewport.x,
      view.y * 2.0 * frame.focal / frame.viewport.y,
      (depth * 0.5 + 0.5) * view.z,
      view.z);
  }
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  let color = textureSample(source, sourceSampler, input.uv);
  if (color.a * object.opacity <= 8.0 / 255.0) {
    discard;
  }
  return pick.color;
}
