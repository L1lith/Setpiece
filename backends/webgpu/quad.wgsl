// Retained textured-quad scene pass.
//
// This is the WebGPU counterpart of the WebGL2 runtime's vertex/fragment pair.
// The perspective divide stays in w so texture coordinates interpolate
// projectively; dividing view.xy by view.z before emitting w=1 bends straight
// texture lines at the quad diagonal (AGENTS non-negotiable 103).

struct FrameUniforms {
  view: mat4x4<f32>,
  viewport: vec2<f32>,
  focal: f32,
  orthoScale: f32,
  ortho: u32,
  near: f32,
  far: f32,
  pad0: u32,
  pad1: u32,
};

struct ObjectUniforms {
  model: mat4x4<f32>,
  opacity: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> object: ObjectUniforms;
@group(1) @binding(1) var source: texture_2d<f32>;
@group(1) @binding(2) var sourceSampler: sampler;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> VertexOutput {
  // Same six vertices and UVs as the WebGL2 runtime's quad buffer.
  var positions = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0));
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0), vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 0.0));

  let p = positions[index];
  let view = frame.view * object.model * vec4<f32>(p, 0.0, 1.0);
  var output: VertexOutput;
  output.uv = uvs[index];

  // Match the WebGL2 shader's near-plane behaviour: a vertex behind the near
  // plane is moved far outside clip space so the triangle is not drawn.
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
  return vec4<f32>(color.rgb, color.a * object.opacity);
}
