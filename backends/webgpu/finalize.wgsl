// Premultiplied float RGBA -> straight RGBA8 texture.
//
// This mirrors toRGBA() in engine/src/raster/cpu.js: unpremultiply, clamp,
// round to 8 bits, then store normalized. A storage texture is used instead of
// copyBufferToTexture because the intermediate is float; one final compute pass
// is cheaper than a host round-trip.

struct FinalizeUniforms {
  width: u32,
  height: u32,
  pad0: u32,
  pad1: u32,
};

@group(0) @binding(0) var<storage, read> source: array<vec4<f32>>;
@group(0) @binding(1) var destination: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> uniforms: FinalizeUniforms;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  if (global_id.x >= uniforms.width || global_id.y >= uniforms.height) {
    return;
  }
  let pixel = source[global_id.y * uniforms.width + global_id.x];
  let alpha = clamp(pixel.a, 0.0, 1.0);
  var rgb = vec3<f32>(0.0);
  if (alpha > 0.0) {
    rgb = clamp(pixel.rgb / alpha, vec3<f32>(0.0), vec3<f32>(1.0));
  }
  let red = round(rgb.r * 255.0) / 255.0;
  let green = round(rgb.g * 255.0) / 255.0;
  let blue = round(rgb.b * 255.0) / 255.0;
  let storedAlpha = round(alpha * 255.0) / 255.0;
  textureStore(
    destination,
    vec2<i32>(i32(global_id.x), i32(global_id.y)),
    vec4<f32>(red, green, blue, storedAlpha));
}
