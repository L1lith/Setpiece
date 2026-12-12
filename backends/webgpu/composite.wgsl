// Composite one fill's coverage into the object's premultiplied float buffer.
//
// The CPU reference blends in float premultiplied RGBA and converts to straight
// RGBA once, at the end. Keeping the intermediate buffer float (instead of
// ping-ponging RGBA8 textures) makes the final pixels agree with `cpu.js` and
// avoids per-fill 8-bit rounding.

struct CompositeUniforms {
  // x, y, width, height of this fill's clipped device-space rectangle
  rect: vec4<u32>,
  // coverage row words, object texture width, object texture height, unused
  geometry: vec4<u32>,
  // straight sRGB colour and alpha already multiplied by fill-opacity
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uniforms: CompositeUniforms;
@group(0) @binding(1) var<storage, read> coverage: array<u32>;
@group(0) @binding(2) var<storage, read_write> destinationBuffer: array<vec4<f32>>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  if (global_id.x >= uniforms.rect.z || global_id.y >= uniforms.rect.w) {
    return;
  }

  let rowWords = uniforms.geometry.x;
  let textureWidth = uniforms.geometry.y;
  let word = coverage[global_id.y * rowWords + (global_id.x >> 2u)];
  let byte = (word >> ((global_id.x & 3u) * 8u)) & 0xffu;
  let coverageValue = f32(byte) / 255.0;
  let alpha = coverageValue * uniforms.color.a;
  if (alpha <= 0.0) {
    return;
  }

  let index = (uniforms.rect.y + global_id.y) * textureWidth
    + (uniforms.rect.x + global_id.x);
  let destination = destinationBuffer[index];
  // Premultiplied source-over, identical to blendPixel() in engine/src/raster/cpu.js.
  destinationBuffer[index] = vec4<f32>(uniforms.color.rgb * alpha, alpha)
    + destination * (1.0 - alpha);
}
