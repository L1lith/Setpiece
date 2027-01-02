// WebGL2 retained textured-plane backend.
//
// This is the original runtime path, moved behind the same backend interface as
// the WebGPU renderer so the playable fallback is selected at boot instead of
// duplicated. Assets are baked once through the CPU reference and uploaded as
// textures; the frame loop only updates uniforms and issues one quad draw per
// object.

import { renderFrame } from '../engine/src/frame.js';
import { materialColors } from '../engine/src/material.js';
import {
  LIGHTING_FUNCTIONS_GLSL,
  LIGHTING_UNIFORMS_GLSL,
  lightingUniforms,
} from '../engine/src/lighting.js';
import { VOXEL_LIGHT_COLORS_GLSL } from '../engine/src/voxel-light.js';
import { createShaderPackRenderer } from './shader-pack-gl.js';
import { invert as invertMatrix } from '../engine/src/mat4.js';

const LIT_VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec2 a_position;
  layout(location = 1) in vec2 a_uv;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  uniform int u_fisheye;
  uniform float u_fisheye_warp;
  uniform float u_fisheye_half_fov;
  uniform float u_fisheye_far;
  uniform int u_flip_y;
  uniform vec3 u_camera_pos;
  uniform float u_roughness;
  uniform float u_metallic;
  out vec2 v_uv;
  out vec3 v_light;
  ${LIGHTING_UNIFORMS_GLSL}
  ${LIGHTING_FUNCTIONS_GLSL}
  void main() {
    vec4 world = u_model * vec4(a_position, 0.0, 1.0);
    vec4 view = u_view * world;
    // Proper homogeneous near clipping: keep w = view.z and let the GPU clip
    // triangles crossing the near plane. Discarding any vertex behind the
    // camera erased large geometry (the floor cube) as soon as the camera stood
    // inside its footprint, as a third-person camera does.
    if (u_fisheye == 1) {
      vec3 fv = view.xyz;
      float fr = length(fv);
      float theta = acos(clamp(fv.z / max(fr, 1e-6), -1.0, 1.0));
      float phi = atan(fv.y, fv.x);
      float A = clamp(u_fisheye_half_fov, 1e-4, 1.5707);
      float mapR = 0.0;
      if (u_fisheye_warp < 1e-6) {
        if (fv.z <= u_near) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          mapR = -1.0;
        } else {
          mapR = tan(min(theta, 1.5707)) / tan(A);
        }
      } else if (u_fisheye_warp > 0.999999) {
        mapR = theta / 3.14159265358979;
      } else {
        float rim = A + u_fisheye_warp * (3.14159265358979 - A);
        float k = 1.0 / (1.0 - u_fisheye_warp);
        float sc = tan(rim / k);
        float pole = k * 3.14159265358979 * 0.5;
        mapR = tan(min(theta, pole - 1e-5) / k) / sc;
      }
      if (mapR >= 0.0) {
        float radius = min(u_viewport.x, u_viewport.y) * 0.5;
        float rad = mapR * radius;
        float cx = max(u_viewport.x * 0.5, 1e-6);
        float cy = max(u_viewport.y * 0.5, 1e-6);
        float fsNear = 0.05;
        float fsFar = max(u_fisheye_far, fsNear + 1.0);
        float clipZ = clamp((fr - fsNear) / (fsFar - fsNear), 0.0, 1.0) * 2.0 - 1.0;
        gl_Position = vec4(rad * cos(phi) / cx, rad * sin(phi) / cy, clipZ, 1.0);
      }
    } else if (u_ortho == 1) {
      float clipZ = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        clipZ, 1.0);
    } else {
      float clipZ = ((u_far + u_near) * view.z - 2.0 * u_far * u_near)
        / max(u_far - u_near, 1e-6);
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        clipZ,
        view.z);
    }
    vec3 worldNormal = normalize(mat3(u_model) * vec3(0.0, 0.0, 1.0));
    vec3 viewDir = normalize(u_camera_pos - world.xyz);
    v_light = lightingFactor(world.xyz, worldNormal, viewDir, u_roughness, u_metallic);
    v_uv = vec2(a_uv.x, u_flip_y == 1 ? 1.0 - a_uv.y : a_uv.y);
  }`;

// Shadowed lit quad shader. Per-light unshadowed diffuse/specular is
// evaluated at the vertices (the cheap path that measured 60 FPS on software
// GL) and combined in the fragment shader with a receiver-space visibility
// lightmap sampled once per pixel. The lightmap is baked on the CPU from the
// same analytic soft-shadow oracle and cached across camera moves, so orbit
// and pan cost two texture samples rather than a per-pixel ray/quad loop.
const LIT_SHADOW_VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec2 a_position;
  layout(location = 1) in vec2 a_uv;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  uniform int u_fisheye;
  uniform float u_fisheye_warp;
  uniform float u_fisheye_half_fov;
  uniform float u_fisheye_far;
  uniform int u_flip_y;
  uniform vec3 u_camera_pos;
  uniform float u_roughness;
  uniform float u_metallic;
  out vec2 v_uv;
  out vec3 v_base;
  out vec3 v_direct[8];
  ${LIGHTING_UNIFORMS_GLSL}
  ${LIGHTING_FUNCTIONS_GLSL}
  void main() {
    vec4 world = u_model * vec4(a_position, 0.0, 1.0);
    vec4 view = u_view * world;
    if (u_fisheye == 1) {
      vec3 fv = view.xyz;
      float fr = length(fv);
      float theta = acos(clamp(fv.z / max(fr, 1e-6), -1.0, 1.0));
      float phi = atan(fv.y, fv.x);
      float A = clamp(u_fisheye_half_fov, 1e-4, 1.5707);
      float mapR = 0.0;
      if (u_fisheye_warp < 1e-6) {
        if (fv.z <= u_near) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          mapR = -1.0;
        } else {
          mapR = tan(min(theta, 1.5707)) / tan(A);
        }
      } else if (u_fisheye_warp > 0.999999) {
        mapR = theta / 3.14159265358979;
      } else {
        float rim = A + u_fisheye_warp * (3.14159265358979 - A);
        float k = 1.0 / (1.0 - u_fisheye_warp);
        float sc = tan(rim / k);
        float pole = k * 3.14159265358979 * 0.5;
        mapR = tan(min(theta, pole - 1e-5) / k) / sc;
      }
      if (mapR >= 0.0) {
        float radius = min(u_viewport.x, u_viewport.y) * 0.5;
        float rad = mapR * radius;
        float cx = max(u_viewport.x * 0.5, 1e-6);
        float cy = max(u_viewport.y * 0.5, 1e-6);
        float fsNear = 0.05;
        float fsFar = max(u_fisheye_far, fsNear + 1.0);
        float clipZ = clamp((fr - fsNear) / (fsFar - fsNear), 0.0, 1.0) * 2.0 - 1.0;
        gl_Position = vec4(rad * cos(phi) / cx, rad * sin(phi) / cy, clipZ, 1.0);
      }
    } else if (u_ortho == 1) {
      float clipZ = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        clipZ, 1.0);
    } else {
      float clipZ = ((u_far + u_near) * view.z - 2.0 * u_far * u_near)
        / max(u_far - u_near, 1e-6);
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        clipZ,
        view.z);
    }
    v_uv = vec2(a_uv.x, u_flip_y == 1 ? 1.0 - a_uv.y : a_uv.y);
    if (u_lighting_enabled == 0) {
      v_base = vec3(1.0);
      for (int i = 0; i < 8; i++) v_direct[i] = vec3(0.0);
      return;
    }
    vec3 worldNormal = normalize(mat3(u_model) * vec3(0.0, 0.0, 1.0));
    vec3 V = normalize(u_camera_pos - world.xyz);
    vec3 N = normalize(worldNormal);
    if (dot(N, V) < 0.0) N = -N;
    float rough = clamp(u_roughness, 0.0, 1.0);
    float metal = clamp(u_metallic, 0.0, 1.0);
    float metalScale = 1.0 - metal * 0.35;
    v_base = (u_ambient + envIrradiance(N)) * metalScale * u_exposure;
    for (int i = 0; i < 8; i++) {
      if (i >= u_light_count) {
        v_direct[i] = vec3(0.0);
        continue;
      }
      vec4 params = u_light_params[i];
      vec3 L;
      float attenuation = 1.0;
      if (params.x < 0.5) {
        L = normalize(u_light_dir[i]);
      } else {
        vec3 delta = u_light_pos[i] - world.xyz;
        float distance = length(delta);
        if (distance < 1e-5) {
          v_direct[i] = vec3(0.0);
          continue;
        }
        L = delta / distance;
        float ratio = distance / max(params.y, 1e-4);
        attenuation = 1.0 / (1.0 + ratio * ratio);
        if (params.x > 1.5) {
          float cosAngle = -dot(L, normalize(u_light_dir[i]));
          float cone = clamp((cosAngle - params.z) / max(params.w - params.z, 1e-5), 0.0, 1.0);
          attenuation *= cone * cone;
        }
      }
      float ndotl = max(dot(N, L), 0.0);
      if (ndotl <= 0.0) {
        v_direct[i] = vec3(0.0);
        continue;
      }
      vec3 radiance = u_light_color[i] * attenuation;
      vec3 H = normalize(L + V);
      float ndoth = max(dot(N, H), 0.0);
      float shininess = 4.0 + (1.0 - rough) * (1.0 - rough) * 180.0;
      float spec = pow(ndoth, shininess) * (0.08 + (1.0 - rough) * 0.42) * ndotl * attenuation;
      v_direct[i] = ((radiance * ndotl) * metalScale + u_light_color[i] * spec) * u_exposure;
    }
  }`;

const FRAGMENT_LIT_SHADOW_SOURCE = `#version 300 es
  precision highp float;
  uniform sampler2D u_texture;
  uniform sampler2D u_shadow_map0;
  uniform sampler2D u_shadow_map1;
  uniform int u_shadow_second;
  uniform float u_light_shadow_only[8];
  uniform float u_opacity;
  uniform float u_alpha_clip;
  uniform vec3 u_emission;
  in vec2 v_uv;
  in vec3 v_base;
  in vec3 v_direct[8];
  out vec4 outColor;
  vec3 outputEncode(vec3 c) {
    return sqrt(clamp(c, 0.0, 1.0));
  }
  void main() {
    vec4 color = texture(u_texture, v_uv);
    if (color.a <= 0.0) discard;
    if (color.a < u_alpha_clip) discard;
    vec3 base = color.rgb * color.rgb;
    vec3 emission = u_emission * u_emission;
    vec4 visA = texture(u_shadow_map0, v_uv);
    vec4 visB = vec4(0.0);
    if (u_shadow_second == 1) visB = texture(u_shadow_map1, v_uv);
    vec3 factor = v_base;
    // Normal lights add direct * visibility. Shadow-only lights add no light
    // (mode=1): direct * (visibility - 1) subtracts exactly the shadowed
    // part of what they would have contributed, leaving unblocked surfaces
    // untouched while still casting their silhouette shadow.
    factor += v_direct[0] * mix(visA.r, visA.r - 1.0, u_light_shadow_only[0]);
    factor += v_direct[1] * mix(visA.g, visA.g - 1.0, u_light_shadow_only[1]);
    factor += v_direct[2] * mix(visA.b, visA.b - 1.0, u_light_shadow_only[2]);
    factor += v_direct[3] * mix(visA.a, visA.a - 1.0, u_light_shadow_only[3]);
    factor += v_direct[4] * mix(visB.r, visB.r - 1.0, u_light_shadow_only[4]);
    factor += v_direct[5] * mix(visB.g, visB.g - 1.0, u_light_shadow_only[5]);
    factor += v_direct[6] * mix(visB.b, visB.b - 1.0, u_light_shadow_only[6]);
    factor += v_direct[7] * mix(visB.a, visB.a - 1.0, u_light_shadow_only[7]);
    // Match the CPU oracle: darkening clamps lighting to zero rather than
    // eating into authored emission.
    factor = max(factor, vec3(0.0));
    outColor = vec4(outputEncode(base * factor + emission), color.a * u_opacity);
  }`;

const VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec2 a_position;
  layout(location = 1) in vec2 a_uv;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  uniform int u_fisheye;
  uniform float u_fisheye_warp;
  uniform float u_fisheye_half_fov;
  uniform float u_fisheye_far;
  uniform int u_flip_y;
  out vec2 v_uv;

  void main() {
    vec4 view = u_view * u_model * vec4(a_position, 0.0, 1.0);
    // Proper homogeneous near clipping: keep w = view.z and let the GPU clip
    // triangles crossing the near plane. Discarding any vertex behind the
    // camera erased large geometry (the floor cube) as soon as the camera stood
    // inside its footprint, as a third-person camera does.
    if (u_fisheye == 1) {
      vec3 fv = view.xyz;
      float fr = length(fv);
      float theta = acos(clamp(fv.z / max(fr, 1e-6), -1.0, 1.0));
      float phi = atan(fv.y, fv.x);
      float A = clamp(u_fisheye_half_fov, 1e-4, 1.5707);
      float mapR = 0.0;
      if (u_fisheye_warp < 1e-6) {
        if (fv.z <= u_near) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          mapR = -1.0;
        } else {
          mapR = tan(min(theta, 1.5707)) / tan(A);
        }
      } else if (u_fisheye_warp > 0.999999) {
        mapR = theta / 3.14159265358979;
      } else {
        float rim = A + u_fisheye_warp * (3.14159265358979 - A);
        float k = 1.0 / (1.0 - u_fisheye_warp);
        float sc = tan(rim / k);
        float pole = k * 3.14159265358979 * 0.5;
        mapR = tan(min(theta, pole - 1e-5) / k) / sc;
      }
      if (mapR >= 0.0) {
        float radius = min(u_viewport.x, u_viewport.y) * 0.5;
        float rad = mapR * radius;
        float cx = max(u_viewport.x * 0.5, 1e-6);
        float cy = max(u_viewport.y * 0.5, 1e-6);
        float fsNear = 0.05;
        float fsFar = max(u_fisheye_far, fsNear + 1.0);
        float clipZ = clamp((fr - fsNear) / (fsFar - fsNear), 0.0, 1.0) * 2.0 - 1.0;
        gl_Position = vec4(rad * cos(phi) / cx, rad * sin(phi) / cy, clipZ, 1.0);
      }
    } else if (u_ortho == 1) {
      float clipZ = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        clipZ, 1.0);
    } else {
      float clipZ = ((u_far + u_near) * view.z - 2.0 * u_far * u_near)
        / max(u_far - u_near, 1e-6);
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        clipZ,
        view.z);
    }
    v_uv = vec2(a_uv.x, u_flip_y == 1 ? 1.0 - a_uv.y : a_uv.y);
  }`;

const FRAGMENT_SOURCE = `#version 300 es
  precision highp float;
  uniform sampler2D u_texture;
  uniform float u_opacity;
  uniform float u_alpha_clip;
  in vec2 v_uv;
  out vec4 outColor;
  void main() {
    vec4 color = texture(u_texture, v_uv);
    if (color.a <= 0.0) discard;
    if (color.a < u_alpha_clip) discard;
    outColor = vec4(color.rgb, color.a * u_opacity);
  }`;

const FRAGMENT_LIT_SOURCE = `#version 300 es
  precision highp float;
  uniform sampler2D u_texture;
  uniform float u_opacity;
  uniform float u_alpha_clip;
  uniform vec3 u_emission;
  in vec2 v_uv;
  in vec3 v_light;
  out vec4 outColor;
  vec3 outputEncode(vec3 c) {
    return sqrt(clamp(c, 0.0, 1.0));
  }
  void main() {
    vec4 color = texture(u_texture, v_uv);
    if (color.a <= 0.0) discard;
    if (color.a < u_alpha_clip) discard;
    vec3 base = color.rgb * color.rgb;
    vec3 emission = u_emission * u_emission;
    outColor = vec4(outputEncode(base * v_light + emission), color.a * u_opacity);
  }`;

// Extrusion side walls are one mesh per object: two triangles per contour edge,
// each corner carrying its own colour. The band is drawn with the depth test on
// so far walls cannot paint over near ones. The CPU path sorts the quads far to
// near per frame; a mesh cannot, because a wall's screen order changes with the
// camera and rebuilding the mesh per camera frame would defeat the retained
// path. The projection math is identical to the textured-quad program,
// including keeping the perspective divide in w.
const BLIT_VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec2 a_position;
  out vec2 v_uv;
  void main() {
    v_uv = a_position;
    gl_Position = vec4(a_position * 2.0 - 1.0, 0.0, 1.0);
  }`;
const BLIT_FRAGMENT_SOURCE = `#version 300 es
  precision highp float;
  uniform sampler2D u_texture;
  in vec2 v_uv;
  out vec4 outColor;
  void main() { outColor = texture(u_texture, v_uv); }`;

// Fisheye is rendered as six 90-degree cube faces and composited by this
// fragment shader. Per-vertex radial projection on the mesh stretched large
// near-camera floor/wall quads across the rim (the operator's "ghost blocks");
// a cubemap is exact for arbitrary triangles, near-camera geometry and the
// atan branch cut, while still using the normal perspective-correct rasterizer
// for every retained mesh and textured quad.
const FISHEYE_FRAGMENT_SOURCE = `#version 300 es
  precision highp float;
  uniform samplerCube u_cube;
  uniform vec4 u_region;
  uniform float u_half_fov;
  uniform float u_warp;
  out vec4 outColor;
  const float PI = 3.141592653589793;
  void main() {
    vec2 p = gl_FragCoord.xy - vec2(u_region.x + u_region.z * 0.5, u_region.y + u_region.w * 0.5);
    float radius = max(min(u_region.z, u_region.w) * 0.5, 1e-4);
    float rho = length(p) / radius;
    float A = clamp(u_half_fov, 1e-4, PI * 0.5 - 1e-4);
    float theta;
    if (u_warp < 1e-6) {
      theta = atan(min(max(rho, 0.0), 1e4) * tan(A));
    } else if (u_warp > 0.999999) {
      theta = min(max(rho, 0.0) * PI, PI);
    } else {
      float k = 1.0 / (1.0 - u_warp);
      float rim = A + u_warp * (PI - A);
      float scale = tan(rim / k);
      theta = min(k * atan(max(rho, 0.0) * scale), PI);
    }
    float phi = atan(p.y, p.x);
    float st = sin(theta);
    vec3 dir = vec3(st * cos(phi), st * sin(phi), cos(theta));
    outColor = texture(u_cube, dir);
  }`;

// OpenGL cube-map face axes relative to the base camera view (sc, tc, ma).
// Rendering each face with a 90-degree perspective view whose rows are these
// axes makes the FBO face texture sample correctly through texture(samplerCube).
const CUBE_FACE_BASIS = [
  { sc: [0, 0, -1], tc: [0, -1, 0], ma: [1, 0, 0] },  // +X
  { sc: [0, 0, 1], tc: [0, -1, 0], ma: [-1, 0, 0] },  // -X
  { sc: [1, 0, 0], tc: [0, 0, 1], ma: [0, 1, 0] },    // +Y
  { sc: [1, 0, 0], tc: [0, 0, -1], ma: [0, -1, 0] },  // -Y
  { sc: [1, 0, 0], tc: [0, -1, 0], ma: [0, 0, 1] },   // +Z
  { sc: [-1, 0, 0], tc: [0, -1, 0], ma: [0, 0, -1] }, // -Z
];

function cubeFaceView(baseView, faceIndex) {
  const basis = CUBE_FACE_BASIS[faceIndex] || CUBE_FACE_BASIS[0];
  const out = new Array(16);
  for (let column = 0; column < 4; column += 1) {
    const x = baseView[column * 4];
    const y = baseView[column * 4 + 1];
    const z = baseView[column * 4 + 2];
    const w = baseView[column * 4 + 3];
    out[column * 4] = basis.sc[0] * x + basis.sc[1] * y + basis.sc[2] * z;
    out[column * 4 + 1] = basis.tc[0] * x + basis.tc[1] * y + basis.tc[2] * z;
    out[column * 4 + 2] = basis.ma[0] * x + basis.ma[1] * y + basis.ma[2] * z;
    out[column * 4 + 3] = w;
  }
  return out;
}

// True when the face basis is a reflection of the base view (the cube-map
// table's sc/tc/ma axes are all left-handed relative to this engine's +Z-forward
// view space). Reflections reverse screen-space triangle winding, so the
// retained cull front-face rule must be inverted for cube face passes.
function cubeFaceReflects(faceIndex) {
  const basis = CUBE_FACE_BASIS[faceIndex] || CUBE_FACE_BASIS[0];
  const { sc, tc, ma } = basis;
  const cx = tc[1] * ma[2] - tc[2] * ma[1];
  const cy = tc[2] * ma[0] - tc[0] * ma[2];
  const cz = tc[0] * ma[1] - tc[1] * ma[0];
  return sc[0] * cx + sc[1] * cy + sc[2] * cz < 0;
}

const MESH_VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec3 a_position;
  layout(location = 1) in vec3 a_normal;
  layout(location = 2) in vec2 a_uv;
  layout(location = 3) in vec4 a_color;
  layout(location = 4) in vec2 a_bary;
  layout(location = 5) in vec2 a_voxel;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  uniform int u_fisheye;
  uniform float u_fisheye_warp;
  uniform float u_fisheye_half_fov;
  uniform float u_fisheye_far;
  uniform float u_tile_size;
  uniform float u_rot_cos;
  uniform float u_rot_sin;
  out vec3 v_world;
  out vec3 v_normal;
  out vec2 v_uv;
  out vec2 v_matuv;
  out vec4 v_color;
  out vec2 v_bary;
  flat out vec2 v_voxel;
  out vec3 v_local;
  out vec3 v_local_normal;

  void main() {
    vec4 world = u_model * vec4(a_position, 1.0);
    vec4 view = u_view * world;
    // Proper homogeneous near clipping: keep w = view.z and let the GPU clip
    // triangles crossing the near plane. Discarding any vertex behind the
    // camera erased large geometry (the floor cube) as soon as the camera stood
    // inside its footprint, as a third-person camera does.
    if (u_fisheye == 1) {
      vec3 fv = view.xyz;
      float fr = length(fv);
      float theta = acos(clamp(fv.z / max(fr, 1e-6), -1.0, 1.0));
      float phi = atan(fv.y, fv.x);
      float A = clamp(u_fisheye_half_fov, 1e-4, 1.5707);
      float mapR = 0.0;
      if (u_fisheye_warp < 1e-6) {
        if (fv.z <= u_near) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          mapR = -1.0;
        } else {
          mapR = tan(min(theta, 1.5707)) / tan(A);
        }
      } else if (u_fisheye_warp > 0.999999) {
        mapR = theta / 3.14159265358979;
      } else {
        float rim = A + u_fisheye_warp * (3.14159265358979 - A);
        float k = 1.0 / (1.0 - u_fisheye_warp);
        float sc = tan(rim / k);
        float pole = k * 3.14159265358979 * 0.5;
        mapR = tan(min(theta, pole - 1e-5) / k) / sc;
      }
      if (mapR >= 0.0) {
        float radius = min(u_viewport.x, u_viewport.y) * 0.5;
        float rad = mapR * radius;
        float cx = max(u_viewport.x * 0.5, 1e-6);
        float cy = max(u_viewport.y * 0.5, 1e-6);
        float fsNear = 0.05;
        float fsFar = max(u_fisheye_far, fsNear + 1.0);
        float clipZ = clamp((fr - fsNear) / (fsFar - fsNear), 0.0, 1.0) * 2.0 - 1.0;
        gl_Position = vec4(rad * cos(phi) / cx, rad * sin(phi) / cy, clipZ, 1.0);
      }
    } else if (u_ortho == 1) {
      float clipZ = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        clipZ, 1.0);
    } else {
      float clipZ = ((u_far + u_near) * view.z - 2.0 * u_far * u_near)
        / max(u_far - u_near, 1e-6);
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        clipZ,
        view.z);
    }
    v_world = world.xyz;
    v_normal = mat3(u_model) * a_normal;
    v_uv = a_uv;
    v_color = a_color;
    v_bary = a_bary;
    v_voxel = a_voxel;
    v_local = a_position;
    v_local_normal = a_normal;
    // World-space material coordinates are linear in world position and the
    // dominant world-normal axis is constant on a flat face, so the checker/grid
    // plane projection can be done per vertex and interpolated perspective-
    // correctly. That leaves a few ALU ops per fragment instead of normalize +
    // axis switch + rotation, which matters on software GL and integrated GPUs.
    vec3 an = abs(mat3(u_model) * a_normal);
    vec2 p;
    if (an.y >= an.x && an.y >= an.z) p = vec2(world.x, world.z);
    else if (an.z >= an.x) p = vec2(world.x, world.y);
    else p = vec2(world.z, world.y);
    v_matuv = vec2(p.x * u_rot_cos - p.y * u_rot_sin,
                   p.x * u_rot_sin + p.y * u_rot_cos) / max(u_tile_size, 1e-4);
  }`;

const MESH_LIT_VERTEX_SOURCE = `#version 300 es
  layout(location = 0) in vec3 a_position;
  layout(location = 1) in vec3 a_normal;
  layout(location = 2) in vec2 a_uv;
  layout(location = 3) in vec4 a_color;
  layout(location = 4) in vec2 a_bary;
  layout(location = 5) in vec2 a_voxel;
  uniform mat4 u_view;
  uniform mat4 u_model;
  uniform vec2 u_viewport;
  uniform float u_focal;
  uniform float u_ortho_scale;
  uniform int u_ortho;
  uniform float u_near;
  uniform float u_far;
  uniform int u_fisheye;
  uniform float u_fisheye_warp;
  uniform float u_fisheye_half_fov;
  uniform float u_fisheye_far;
  uniform float u_tile_size;
  uniform float u_rot_cos;
  uniform float u_rot_sin;
  uniform vec3 u_camera_pos;
  uniform float u_roughness;
  uniform float u_metallic;
  out vec3 v_world;
  out vec3 v_normal;
  out vec2 v_uv;
  out vec2 v_matuv;
  out vec4 v_color;
  out vec2 v_bary;
  flat out vec2 v_voxel;
  out vec3 v_local;
  out vec3 v_local_normal;
  out vec3 v_light;
  out vec3 v_block_light;
  out vec3 v_block_emission;
  ${LIGHTING_UNIFORMS_GLSL}
  ${LIGHTING_FUNCTIONS_GLSL}
  ${VOXEL_LIGHT_COLORS_GLSL}

  void main() {
    vec4 world = u_model * vec4(a_position, 1.0);
    vec4 view = u_view * world;
    // Proper homogeneous near clipping: keep w = view.z and let the GPU clip
    // triangles crossing the near plane. Discarding any vertex behind the
    // camera erased large geometry (the floor cube) as soon as the camera stood
    // inside its footprint, as a third-person camera does.
    if (u_fisheye == 1) {
      vec3 fv = view.xyz;
      float fr = length(fv);
      float theta = acos(clamp(fv.z / max(fr, 1e-6), -1.0, 1.0));
      float phi = atan(fv.y, fv.x);
      float A = clamp(u_fisheye_half_fov, 1e-4, 1.5707);
      float mapR = 0.0;
      if (u_fisheye_warp < 1e-6) {
        if (fv.z <= u_near) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          mapR = -1.0;
        } else {
          mapR = tan(min(theta, 1.5707)) / tan(A);
        }
      } else if (u_fisheye_warp > 0.999999) {
        mapR = theta / 3.14159265358979;
      } else {
        float rim = A + u_fisheye_warp * (3.14159265358979 - A);
        float k = 1.0 / (1.0 - u_fisheye_warp);
        float sc = tan(rim / k);
        float pole = k * 3.14159265358979 * 0.5;
        mapR = tan(min(theta, pole - 1e-5) / k) / sc;
      }
      if (mapR >= 0.0) {
        float radius = min(u_viewport.x, u_viewport.y) * 0.5;
        float rad = mapR * radius;
        float cx = max(u_viewport.x * 0.5, 1e-6);
        float cy = max(u_viewport.y * 0.5, 1e-6);
        float fsNear = 0.05;
        float fsFar = max(u_fisheye_far, fsNear + 1.0);
        float clipZ = clamp((fr - fsNear) / (fsFar - fsNear), 0.0, 1.0) * 2.0 - 1.0;
        gl_Position = vec4(rad * cos(phi) / cx, rad * sin(phi) / cy, clipZ, 1.0);
      }
    } else if (u_ortho == 1) {
      float clipZ = (view.z - u_near) / max(u_far - u_near, 1e-6) * 2.0 - 1.0;
      gl_Position = vec4(
        view.x * 2.0 * u_ortho_scale / u_viewport.x,
        view.y * 2.0 * u_ortho_scale / u_viewport.y,
        clipZ, 1.0);
    } else {
      float clipZ = ((u_far + u_near) * view.z - 2.0 * u_far * u_near)
        / max(u_far - u_near, 1e-6);
      gl_Position = vec4(
        view.x * 2.0 * u_focal / u_viewport.x,
        view.y * 2.0 * u_focal / u_viewport.y,
        clipZ,
        view.z);
    }
    v_world = world.xyz;
    v_normal = mat3(u_model) * a_normal;
    v_uv = a_uv;
    v_color = a_color;
    v_bary = a_bary;
    v_voxel = a_voxel;
    v_local = a_position;
    v_local_normal = a_normal;
    // Voxel light is packed into the high bits of the per-vertex flag float
    // (see engine/src/voxel-light.js): block level bits 3-6, self emission
    // 7-10, colour index 11-14, material 15-18, sky 19-22. Adding the block
    // light directly to v_light lets it behave like an unshadowed isotropic
    // term; the flood-fill field already accounts for block occlusion.
    float voxelFlags = a_voxel.y;
    float blockLevel = mod(floor(voxelFlags / 8.0), 16.0);
    float emissionLevel = mod(floor(voxelFlags / 128.0), 16.0);
    float lightColorIndex = mod(floor(voxelFlags / 2048.0), 16.0);
    vec3 voxelLight = voxelLightColor(lightColorIndex);
    vec3 blockLight = voxelLight * pow(blockLevel / 15.0, 1.25) * 1.25;
    v_block_light = blockLight;
    v_block_emission = voxelLight * (emissionLevel / 15.0) * 1.4;
    vec3 worldNormal = normalize(mat3(u_model) * a_normal);
    vec3 viewDir = normalize(u_camera_pos - world.xyz);
    v_light = lightingFactor(world.xyz, worldNormal, viewDir, u_roughness, u_metallic) + blockLight;
    vec3 an = abs(mat3(u_model) * a_normal);
    vec2 p;
    if (an.y >= an.x && an.y >= an.z) p = vec2(world.x, world.z);
    else if (an.z >= an.x) p = vec2(world.x, world.y);
    else p = vec2(world.z, world.y);
    v_matuv = vec2(p.x * u_rot_cos - p.y * u_rot_sin,
                   p.x * u_rot_sin + p.y * u_rot_cos) / max(u_tile_size, 1e-4);
  }`;

// The material formula mirrors engine/src/material.js exactly. World position
// and normal are the inputs, so an object's scale changes how many tiles fit
// across it without changing the tile size on the surface.
function meshFragmentSource(mode, lit = false) {
  const common = lit
    ? `#version 300 es
  precision highp float;
  precision highp sampler2DArray;
  precision highp sampler3D;
  uniform float u_opacity;
  uniform float u_tile_size;
  uniform float u_rot_cos;
  uniform float u_rot_sin;
  uniform vec3 u_color_a;
  uniform vec3 u_color_b;
  uniform vec3 u_color_accent;
  uniform vec3 u_emission;
  uniform float u_voxel_outline_mode;
  uniform float u_voxel_outline_width;
  uniform float u_voxel_cell_size;
  uniform vec3 u_voxel_half_extent;
  uniform float u_voxel_mesh;
  uniform float u_voxel_textured;
  uniform float u_voxel_alpha_mode;
  uniform sampler2DArray u_voxel_textures;
  uniform vec3 u_camera_pos;
  uniform float u_roughness;
  uniform float u_metallic;
  uniform int u_rt_enabled;
  uniform int u_rt_shadows;
  uniform int u_rt_reflections;
  uniform int u_rt_preview;
  uniform sampler3D u_rt_volume;
  uniform vec3 u_rt_dims;
  uniform vec3 u_rt_light_dir;
  uniform mat4 u_rt_inv_model;
  in vec2 v_bary;
  flat in vec2 v_voxel;
  in vec3 v_local;
  in vec3 v_local_normal;
  in vec3 v_world;
  in vec3 v_normal;
  in vec2 v_uv;
  in vec2 v_matuv;
  in vec4 v_color;
  in vec3 v_light;
  in vec3 v_block_emission;
  out vec4 outColor;
  vec3 outputEncode(vec3 c) {
    return sqrt(clamp(c, 0.0, 1.0));
  }
  // Ray/voxel DDA over the packed RGBA8 3D texture (see
  // engine/src/voxel-raytrace.js). Cell (x,y,z) spans [x,x+1)^3 in local-grid
  // coordinates. Empty cells have alpha 0; occupied cells alpha >= 16/255.
  bool rtTraceRay(vec3 origin, vec3 direction, out vec4 hit) {
    hit = vec4(0.0);
    vec3 d = direction;
    float len = length(d);
    if (len < 1e-5) return false;
    d /= len;
    ivec3 dims = ivec3(u_rt_dims + 0.5);
    if (dims.x < 1 || dims.y < 1 || dims.z < 1) return false;
    vec3 pos = origin;
    ivec3 cell = ivec3(floor(pos));
    ivec3 stepDir = ivec3(d.x > 0.0 ? 1 : (d.x < 0.0 ? -1 : 0),
                          d.y > 0.0 ? 1 : (d.y < 0.0 ? -1 : 0),
                          d.z > 0.0 ? 1 : (d.z < 0.0 ? -1 : 0));
    vec3 absD = abs(d);
    vec3 tDelta = vec3(
      absD.x < 1e-5 ? 1e9 : 1.0 / absD.x,
      absD.y < 1e-5 ? 1e9 : 1.0 / absD.y,
      absD.z < 1e-5 ? 1e9 : 1.0 / absD.z);
    vec3 nextBoundary = vec3(cell) + max(vec3(stepDir), vec3(0.0));
    vec3 tMax = vec3(
      absD.x < 1e-5 ? 1e9 : (nextBoundary.x - pos.x) / d.x,
      absD.y < 1e-5 ? 1e9 : (nextBoundary.y - pos.y) / d.y,
      absD.z < 1e-5 ? 1e9 : (nextBoundary.z - pos.z) / d.z);
    int maxSteps = u_rt_preview == 1 ? 24 : 96;
    for (int i = 0; i < 96; i++) {
      if (i >= maxSteps) break;
      bool inside = cell.x >= 0 && cell.y >= 0 && cell.z >= 0
        && cell.x < dims.x && cell.y < dims.y && cell.z < dims.z;
      if (!inside) {
        if ((cell.x < 0 && stepDir.x < 0) || (cell.x >= dims.x && stepDir.x > 0)
          || (cell.y < 0 && stepDir.y < 0) || (cell.y >= dims.y && stepDir.y > 0)
          || (cell.z < 0 && stepDir.z < 0) || (cell.z >= dims.z && stepDir.z > 0)) return false;
      } else {
        vec4 tex = texture(u_rt_volume, (vec3(cell) + 0.5) / vec3(dims));
        if (tex.a > 0.004) { hit = tex; return true; }
      }
      if (tMax.x <= tMax.y && tMax.x <= tMax.z) {
        cell.x += stepDir.x; tMax.x += tDelta.x;
      } else if (tMax.y <= tMax.z) {
        cell.y += stepDir.y; tMax.y += tDelta.y;
      } else {
        cell.z += stepDir.z; tMax.z += tDelta.z;
      }
    }
    return false;
  }
  vec4 finishMeshColor(vec3 baseSrgb, float alpha) {
    vec3 base = baseSrgb * baseSrgb;
    vec3 emission = u_emission * u_emission + v_block_emission;
    float shadow = 1.0;
    vec3 tracedReflection = vec3(0.0);
    if (u_rt_enabled == 1 && u_voxel_mesh > 0.5 && u_rt_dims.x > 0.5) {
      vec3 N = normalize(v_normal);
      vec3 V = normalize(u_camera_pos - v_world);
      vec3 localNormal = normalize(v_local_normal);
      vec3 gridStart = v_local / max(u_voxel_cell_size, 1e-4) + u_rt_dims * 0.5 + localNormal * 0.06;
      vec4 hit;
      if (u_rt_shadows == 1) {
        vec3 Lw = normalize(u_rt_light_dir);
        if (max(dot(N, Lw), 0.0) > 0.001) {
          vec3 localL = mat3(u_rt_inv_model) * Lw;
          if (rtTraceRay(gridStart, normalize(localL), hit)) shadow = 0.28;
        }
      }
      if (u_rt_reflections == 1) {
        vec3 R = reflect(-V, N);
        vec3 localR = mat3(u_rt_inv_model) * R;
        if (rtTraceRay(gridStart, normalize(localR), hit)) {
          vec3 hitLinear = hit.rgb * hit.rgb;
          float hitEmission = clamp((hit.a * 255.0 - 16.0) / 239.0, 0.0, 1.0);
          float facing = clamp(dot(N, V), 0.0, 1.0);
          float fresnel = pow(1.0 - facing, 3.0);
          // The DDA volume stores one flat colour per voxel cell, including
          // full-cell colours for non-cube models (torches, panes). A sharp,
          // bright mirror term painted those cells as solid rectangular
          // "ghost blocks" over dark grass, especially near a fisheye camera
          // at grazing angles. Weight by surface gloss, keep dielectric
          // materials (glass/ice/water/portal) reflective, and cap the
          // reflected brightness against the local lit base so a reflection
          // tints the surface instead of replacing it.
          float roughness = clamp(u_roughness, 0.0, 1.0);
          float gloss = 1.0 - roughness;
          float material = u_voxel_mesh > 0.5 ? mod(floor(v_voxel.y / 32768.0), 16.0) : 0.0;
          float dielectric = (material == 7.0 || material == 8.0 || material == 9.0 || material == 10.0) ? 1.0 : 0.0;
          float surfaceGloss = mix(gloss * gloss, 0.9, dielectric);
          float strength = surfaceGloss * (0.14 + fresnel * 0.55) * (0.55 + hitEmission * 0.9);
          vec3 reflected = hitLinear * strength;
          float baseLum = max(max(base.r, base.g), base.b);
          float reflLum = max(max(reflected.r, reflected.g), reflected.b);
          float cap = baseLum * mix(0.38 + fresnel * 0.36, 0.75 + fresnel * 0.55, dielectric) + 0.012;
          if (reflLum > cap) reflected *= cap / max(reflLum, 1e-4);
          tracedReflection = reflected;
        }
      }
    }
    vec3 lit = base * v_light * shadow + emission + tracedReflection;
    return vec4(outputEncode(lit), alpha);
  }
`
    : `#version 300 es
  precision highp float;
  precision highp sampler2DArray;
  uniform float u_opacity;
  uniform float u_tile_size;
  uniform float u_rot_cos;
  uniform float u_rot_sin;
  uniform vec3 u_color_a;
  uniform vec3 u_color_b;
  uniform vec3 u_color_accent;
  uniform float u_voxel_outline_mode;
  uniform float u_voxel_outline_width;
  uniform float u_voxel_cell_size;
  uniform vec3 u_voxel_half_extent;
  uniform float u_voxel_mesh;
  uniform float u_voxel_textured;
  uniform float u_voxel_alpha_mode;
  uniform sampler2DArray u_voxel_textures;
  in vec2 v_bary;
  flat in vec2 v_voxel;
  in vec3 v_local;
  in vec3 v_local_normal;
  in vec3 v_world;
  in vec3 v_normal;
  in vec2 v_uv;
  in vec2 v_matuv;
  in vec4 v_color;
  out vec4 outColor;
  vec4 finishMeshColor(vec3 baseSrgb, float alpha) {
    return vec4(baseSrgb, alpha);
  }
`;
  if (mode === 'color') {
    return `${common}
  vec2 voxelFaceCoord() {
    vec3 an = abs(v_local_normal);
    if (an.x >= an.y && an.x >= an.z) return (v_local.yz + u_voxel_half_extent.yz) / max(u_voxel_cell_size, 1e-4);
    if (an.y >= an.x && an.y >= an.z) return (v_local.xz + u_voxel_half_extent.xz) / max(u_voxel_cell_size, 1e-4);
    return (v_local.xy + u_voxel_half_extent.xy) / max(u_voxel_cell_size, 1e-4);
  }
  void main() {
    vec3 colour = v_color.rgb;
    float alpha = u_voxel_mesh > 0.5 ? u_opacity : v_color.a * u_opacity;
    if (u_voxel_textured > 0.5 && v_voxel.x >= -0.5) {
      vec4 texel = texture(u_voxel_textures, vec3(v_uv, floor(v_voxel.x + 0.5)));
      float alphaCutoff = u_voxel_alpha_mode > 1.5 ? 0.02 : (u_voxel_alpha_mode > 0.5 ? 0.5 : 0.02);
      if (texel.a < alphaCutoff) discard;
      colour = texel.rgb;
      if (mod(floor(v_voxel.y / 4.0), 2.0) > 0.5) colour *= v_color.rgb;
      if (u_voxel_alpha_mode > 1.5) alpha = texel.a * u_opacity;
    }
    if (u_voxel_outline_mode > 0.5) {
      float mask = floor(v_color.a + 0.5);
      float edgeDist = 1e9;
      // Overlay quads and interior faces carry mask 0. Skip the derivative and
      // barycentric distance math for them; on software GL those fwidth-heavy
      // branches dominated every fragment even though no line could be drawn.
      if (mask > 0.5) {
      if (u_voxel_outline_mode < 1.5) {
        if (mod(floor(mask / 64.0), 2.0) > 0.5) {
          vec2 coord = voxelFaceCoord();
          vec2 fw = max(fwidth(coord), vec2(1e-5));
          vec2 d = abs(fract(coord + 0.5) - 0.5) / fw;
          edgeDist = min(d.x, d.y) * 2.0;
        } else {
          vec3 bary = vec3(v_bary.x, v_bary.y, 1.0 - v_bary.x - v_bary.y);
          vec3 dist = bary / max(fwidth(bary), vec3(1e-5));
          if (mod(mask, 2.0) > 0.5) edgeDist = min(edgeDist, dist.x);
          if (mod(floor(mask / 2.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.y);
          if (mod(floor(mask / 4.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.z);
        }
      } else if (u_voxel_outline_mode < 2.5) {
        if (mod(floor(mask / 2048.0), 2.0) > 0.5) {
          vec2 coord = voxelFaceCoord();
          vec2 fw = max(fwidth(coord), vec2(1e-5));
          vec2 frac = fract(coord);
          if (mod(floor(mask / 128.0), 2.0) > 0.5) edgeDist = min(edgeDist, frac.x / fw.x);
          if (mod(floor(mask / 256.0), 2.0) > 0.5) edgeDist = min(edgeDist, (1.0 - frac.x) / fw.x);
          if (mod(floor(mask / 512.0), 2.0) > 0.5) edgeDist = min(edgeDist, frac.y / fw.y);
          if (mod(floor(mask / 1024.0), 2.0) > 0.5) edgeDist = min(edgeDist, (1.0 - frac.y) / fw.y);
        } else {
          vec3 bary = vec3(v_bary.x, v_bary.y, 1.0 - v_bary.x - v_bary.y);
          vec3 dist = bary / max(fwidth(bary), vec3(1e-5));
          if (mod(floor(mask / 8.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.x);
          if (mod(floor(mask / 16.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.y);
          if (mod(floor(mask / 32.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.z);
        }
      } else if (mod(floor(mask / 524288.0), 2.0) > 0.5) {
        vec2 coord = voxelFaceCoord();
        vec2 fw = max(fwidth(coord), vec2(1e-5));
        vec2 frac = fract(coord);
        if (mod(floor(mask / 32768.0), 2.0) > 0.5) edgeDist = min(edgeDist, frac.x / fw.x);
        if (mod(floor(mask / 65536.0), 2.0) > 0.5) edgeDist = min(edgeDist, (1.0 - frac.x) / fw.x);
        if (mod(floor(mask / 131072.0), 2.0) > 0.5) edgeDist = min(edgeDist, frac.y / fw.y);
        if (mod(floor(mask / 262144.0), 2.0) > 0.5) edgeDist = min(edgeDist, (1.0 - frac.y) / fw.y);
      } else {
        vec3 bary = vec3(v_bary.x, v_bary.y, 1.0 - v_bary.x - v_bary.y);
        vec3 dist = bary / max(fwidth(bary), vec3(1e-5));
        if (mod(floor(mask / 4096.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.x);
        if (mod(floor(mask / 8192.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.y);
        if (mod(floor(mask / 16384.0), 2.0) > 0.5) edgeDist = min(edgeDist, dist.z);
      }
      }
      float strength = clamp(u_voxel_outline_width + 0.5 - edgeDist, 0.0, 1.0);
      if (strength > 0.0) {
        float lum = dot(v_color.rgb, vec3(0.299, 0.587, 0.114));
        vec3 outlineColour = lum > 0.16 ? vec3(0.025, 0.03, 0.035) : vec3(0.96, 0.97, 0.98);
        colour = mix(colour, outlineColour, strength);
      }
      if (u_voxel_alpha_mode < 1.5) alpha = u_opacity;
    }
    outColor = finishMeshColor(colour, alpha);
  }`;
  }
  if (mode === 'checker') {
    return `${common}
  void main() {
    float parity = mod(floor(v_matuv.x) + floor(v_matuv.y), 2.0);
    outColor = finishMeshColor(parity < 0.5 ? u_color_a : u_color_b, u_opacity);
  }`;
  }
  if (mode === 'grid') {
    return `${common}
  void main() {
    float parity = mod(floor(v_matuv.x) + floor(v_matuv.y), 2.0);
    vec3 cell = parity < 0.5 ? u_color_a : u_color_b;
    float fu = fract(v_matuv.x);
    float fv = fract(v_matuv.y);
    if (fu < 0.055 || fv < 0.055) cell = u_color_accent;
    outColor = finishMeshColor(cell, u_opacity);
  }`;
  }
  return `${common}
  vec2 rotatePlane(vec2 p) {
    return vec2(p.x * u_rot_cos - p.y * u_rot_sin,
                p.x * u_rot_sin + p.y * u_rot_cos);
  }
  vec3 patternAt(vec2 uv) {
    float parity = mod(floor(uv.x) + floor(uv.y), 2.0);
    return parity < 0.5 ? u_color_a : u_color_b;
  }
  vec2 projectionUV(vec3 p, vec3 n) {
    float nx = abs(n.x);
    float ny = abs(n.y);
    float nz = abs(n.z);
    vec2 plane;
    if (ny >= nx && ny >= nz) plane = rotatePlane(vec2(p.x, p.z));
    else if (nz >= nx) plane = rotatePlane(vec2(p.x, p.y));
    else plane = rotatePlane(vec2(p.z, p.y));
    return plane / max(u_tile_size, 1e-4);
  }
  void main() {
    vec3 n = normalize(v_normal);
    vec3 weight = pow(abs(n), vec3(4.0));
    float total = max(weight.x + weight.y + weight.z, 1e-6);
    vec3 colour = patternAt(projectionUV(v_world, vec3(1.0, 0.0, 0.0))) * weight.x / total
      + patternAt(projectionUV(v_world, vec3(0.0, 1.0, 0.0))) * weight.y / total
      + patternAt(projectionUV(v_world, vec3(0.0, 0.0, 1.0))) * weight.z / total;
    outColor = finishMeshColor(colour, u_opacity);
  }`;
}

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || 'shader compilation failed');
  }
  return shader;
}

export function createWebGL2Backend(canvas, options = {}) {
  const gl = canvas.getContext('webgl2', {
    alpha: options.alpha === true,
    antialias: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: Boolean(options.preserveDrawingBuffer),
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is required by the runtime');
  let shaderPackRenderer = null;
  const packState = { info: null, error: null };

  function linkProgram(vertexSource, fragmentSource) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'shader link failed');
    }
    return program;
  }
  function programUniforms(program) {
    return {
      view: gl.getUniformLocation(program, 'u_view'),
      model: gl.getUniformLocation(program, 'u_model'),
      viewport: gl.getUniformLocation(program, 'u_viewport'),
      focal: gl.getUniformLocation(program, 'u_focal'),
      orthoScale: gl.getUniformLocation(program, 'u_ortho_scale'),
      ortho: gl.getUniformLocation(program, 'u_ortho'),
      fisheye: gl.getUniformLocation(program, 'u_fisheye'),
      fisheyeWarp: gl.getUniformLocation(program, 'u_fisheye_warp'),
      fisheyeHalfFov: gl.getUniformLocation(program, 'u_fisheye_half_fov'),
      fisheyeFar: gl.getUniformLocation(program, 'u_fisheye_far'),
      near: gl.getUniformLocation(program, 'u_near'),
      far: gl.getUniformLocation(program, 'u_far'),
      flipY: gl.getUniformLocation(program, 'u_flip_y'),
      texture: gl.getUniformLocation(program, 'u_texture'),
      opacity: gl.getUniformLocation(program, 'u_opacity'),
      alphaClip: gl.getUniformLocation(program, 'u_alpha_clip'),
      materialMode: gl.getUniformLocation(program, 'u_material_mode'),
      materialPreset: gl.getUniformLocation(program, 'u_preset'),
      materialTileSize: gl.getUniformLocation(program, 'u_tile_size'),
      materialRotation: gl.getUniformLocation(program, 'u_rotation'),
      materialColorA: gl.getUniformLocation(program, 'u_color_a'),
      materialColorB: gl.getUniformLocation(program, 'u_color_b'),
      materialAccent: gl.getUniformLocation(program, 'u_color_accent'),
      rotCos: gl.getUniformLocation(program, 'u_rot_cos'),
      rotSin: gl.getUniformLocation(program, 'u_rot_sin'),
      lightingEnabled: gl.getUniformLocation(program, 'u_lighting_enabled'),
      exposure: gl.getUniformLocation(program, 'u_exposure'),
      envEnabled: gl.getUniformLocation(program, 'u_env_enabled'),
      ambient: gl.getUniformLocation(program, 'u_ambient'),
      envSH: gl.getUniformLocation(program, 'u_env_sh[0]'),
      lightCount: gl.getUniformLocation(program, 'u_light_count'),
      lightPos: gl.getUniformLocation(program, 'u_light_pos[0]'),
      lightDir: gl.getUniformLocation(program, 'u_light_dir[0]'),
      lightColor: gl.getUniformLocation(program, 'u_light_color[0]'),
      lightParams: gl.getUniformLocation(program, 'u_light_params[0]'),
      lightShadowOnly: gl.getUniformLocation(program, 'u_light_shadow_only[0]'),
      cameraPos: gl.getUniformLocation(program, 'u_camera_pos'),
      roughness: gl.getUniformLocation(program, 'u_roughness'),
      metallic: gl.getUniformLocation(program, 'u_metallic'),
      emission: gl.getUniformLocation(program, 'u_emission'),
      shadowMap0: gl.getUniformLocation(program, 'u_shadow_map0'),
      shadowMap1: gl.getUniformLocation(program, 'u_shadow_map1'),
      shadowSecond: gl.getUniformLocation(program, 'u_shadow_second'),
      voxelOutlineMode: gl.getUniformLocation(program, 'u_voxel_outline_mode'),
      voxelOutlineWidth: gl.getUniformLocation(program, 'u_voxel_outline_width'),
      voxelCellSize: gl.getUniformLocation(program, 'u_voxel_cell_size'),
      voxelHalfExtent: gl.getUniformLocation(program, 'u_voxel_half_extent'),
      voxelMesh: gl.getUniformLocation(program, 'u_voxel_mesh'),
      voxelTextured: gl.getUniformLocation(program, 'u_voxel_textured'),
      voxelAlphaMode: gl.getUniformLocation(program, 'u_voxel_alpha_mode'),
      voxelTextures: gl.getUniformLocation(program, 'u_voxel_textures'),
      rayEnabled: gl.getUniformLocation(program, 'u_rt_enabled'),
      rayShadows: gl.getUniformLocation(program, 'u_rt_shadows'),
      rayReflections: gl.getUniformLocation(program, 'u_rt_reflections'),
      rayPreview: gl.getUniformLocation(program, 'u_rt_preview'),
      rayVolume: gl.getUniformLocation(program, 'u_rt_volume'),
      rayDims: gl.getUniformLocation(program, 'u_rt_dims'),
      rayLightDir: gl.getUniformLocation(program, 'u_rt_light_dir'),
      rayInvModel: gl.getUniformLocation(program, 'u_rt_inv_model'),
    };
  }

  const program = linkProgram(VERTEX_SOURCE, FRAGMENT_SOURCE);
  const uniforms = programUniforms(program);
  gl.useProgram(program);
  gl.uniform1i(uniforms.texture, 0);
  const meshPrograms = {};
  for (const mode of ['color', 'checker', 'grid', 'triplanar']) {
    const meshProgram = linkProgram(MESH_VERTEX_SOURCE, meshFragmentSource(mode, false));
    meshPrograms[mode] = { program: meshProgram, uniforms: programUniforms(meshProgram) };
  }
  // Lit programs are compiled only when lighting is first enabled. Editor,
  // unlit Rendered mode and the runtime therefore pay neither shader compile
  // time nor GPU-process memory for lighting they are not using (important on
  // software GL where project-check's many sequential pages accumulate).
  let litProgram = null;
  let litUniforms = null;
  let shadowProgram = null;
  let shadowUniforms = null;
  const meshLitPrograms = {};
  function ensureLightingPrograms() {
    if (litProgram) return;
    litProgram = linkProgram(LIT_VERTEX_SOURCE, FRAGMENT_LIT_SOURCE);
    litUniforms = programUniforms(litProgram);
    gl.useProgram(litProgram);
    gl.uniform1i(litUniforms.texture, 0);
    for (const mode of ['color', 'checker', 'grid', 'triplanar']) {
      const meshLitProgram = linkProgram(MESH_LIT_VERTEX_SOURCE, meshFragmentSource(mode, true));
      meshLitPrograms[mode] = { program: meshLitProgram, uniforms: programUniforms(meshLitProgram) };
    }
    gl.useProgram(program);
  }
  function ensureShadowProgram() {
    if (shadowProgram) return;
    shadowProgram = linkProgram(LIT_SHADOW_VERTEX_SOURCE, FRAGMENT_LIT_SHADOW_SOURCE);
    shadowUniforms = programUniforms(shadowProgram);
    gl.useProgram(shadowProgram);
    gl.uniform1i(shadowUniforms.texture, 0);
    gl.uniform1i(shadowUniforms.shadowMap0, 3);
    gl.uniform1i(shadowUniforms.shadowMap1, 4);
    gl.useProgram(program);
  }

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    0, 0, 0, 1,
    1, 0, 1, 1,
    1, 1, 1, 0,
    0, 0, 0, 1,
    1, 1, 1, 0,
    0, 1, 0, 0,
  ]), gl.STATIC_DRAW);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);

  // Dense unit grid used by shadowed planar receivers. Vertex lighting on a
  // four-corner floor quad interpolated dark corner values across a point
  // light's falloff (CPU per-pixel shading was up to 60 levels brighter under
  // the light). Subdividing the receiver keeps the cheap vertex-lit shader
  // while giving point/spot falloff and specular enough samples to match.
  const gridMeshes = new Map();
  function ensureGridMesh(segments) {
    const count = Math.max(2, Math.min(64, Math.round(segments)));
    let record = gridMeshes.get(count);
    if (record) return record;
    const side = count + 1;
    const vertices = new Float32Array(side * side * 4);
    let offset = 0;
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const u = x / count;
        const v = y / count;
        vertices[offset++] = u;
        vertices[offset++] = v;
        vertices[offset++] = u;
        vertices[offset++] = 1 - v;
      }
    }
    const indices = new Uint16Array(count * count * 6);
    let index = 0;
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        const a = y * side + x;
        const b = a + 1;
        const c = a + side;
        const d = c + 1;
        indices[index++] = a;
        indices[index++] = b;
        indices[index++] = d;
        indices[index++] = a;
        indices[index++] = d;
        indices[index++] = c;
      }
    }
    const vertexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    // ELEMENT_ARRAY_BUFFER binding is part of the currently bound VAO. Do not
    // touch it before the new VAO is bound: creating grid N while an earlier
    // grid VAO was still active overwrote that earlier VAO's index buffer with
    // grid N's, so reusing the earlier grid failed drawElements with
    // INVALID_OPERATION and whole receivers (walls) vanished in Rendered mode.
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    record = { vao, vertexBuffer, indexBuffer, count: indices.length };
    gridMeshes.set(count, record);
    return record;
  }

  gl.useProgram(program);
  gl.uniform1i(uniforms.texture, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  const clear = options.clearColor || [0.05, 0.055, 0.06, 1];
  gl.clearColor(clear[0], clear[1], clear[2], clear[3]);

  const state = { drawCalls: 0, frameMs: 0, bakeMs: 0, raytracing: null };
  let previewTarget = null;
  let cameraEffectProgram = null;
  let cameraEffectSource = '';
  let cameraEffectLocations = null;
  let cameraEffectTarget = null;
  let cameraEffectPreviewTarget = null;
  let cameraEffectVao = null;
  let cameraEffectBuffer = null;
  let cameraEffectBgTexture = null;
  let cameraEffectBgSource = null;
  let cameraEffectBgSize = '';
  let blitProgramEntry = null;
  let fisheyeTarget = null;
  let fisheyeProgramEntry = null;

  // One VAO + VBO per extrusion band. The buffer is reused across depth-drag
  // rebuilds (bufferData replaces the contents) because a drag rebuilds the
  // band every pointer move; creating and deleting GL objects at that rate is
  // pure churn. `vertexCount` is what the render loop draws.
  function createMesh() {
    const buffer = gl.createBuffer();
    const meshVao = gl.createVertexArray();
    gl.bindVertexArray(meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // Interleaved position vec3 + normal vec3 + uv vec2 + colour vec4 = 48 bytes.
    // Normals and UVs are present for the material path; extrusion colours keep
    // using the same vertex buffer instead of a second mesh layout.
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 48, 32);
    gl.bindVertexArray(null);
    return { mode: 'mesh', vao: meshVao, buffer, vertexCount: 0 };
  }

  function createVoxelMesh() {
    const buffer = gl.createBuffer();
    const meshVao = gl.createVertexArray();
    gl.bindVertexArray(meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // 16 floats / 64 bytes: position(3), normal(3), textureUV(2), colour+mask(4),
    // barycentric(2), tile+flags(2).
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 64, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 64, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 64, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 64, 32);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 64, 48);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 2, gl.FLOAT, false, 64, 56);
    gl.bindVertexArray(null);
    return { mode: 'mesh', vao: meshVao, buffer, vertexCount: 0, voxel: true };
  }

  function uploadMesh(resource, positions, normals = null, uvs = null, colors = null) {
    const count = Math.floor(positions.length / 3);
    const data = new Float32Array(count * 12);
    for (let i = 0; i < count; i++) {
      const base = i * 12;
      data[base] = positions[i * 3];
      data[base + 1] = positions[i * 3 + 1];
      data[base + 2] = positions[i * 3 + 2];
      data[base + 3] = normals ? normals[i * 3] : 0;
      data[base + 4] = normals ? normals[i * 3 + 1] : 0;
      data[base + 5] = normals ? normals[i * 3 + 2] : 1;
      data[base + 6] = uvs ? uvs[i * 2] : 0;
      data[base + 7] = uvs ? uvs[i * 2 + 1] : 0;
      data[base + 8] = colors ? colors[i * 4] : 1;
      data[base + 9] = colors ? colors[i * 4 + 1] : 1;
      data[base + 10] = colors ? colors[i * 4 + 2] : 1;
      data[base + 11] = colors ? colors[i * 4 + 3] : 1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, resource.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    resource.vertexCount = count;
    return resource;
  }

  // Upload an already-interleaved 12-float vertex buffer (voxel meshes), so a
  // large geometry update does not allocate and copy a second full-size array.
  function uploadPackedMesh(resource, data, vertexCount = Math.floor((data?.length || 0) / 16)) {
    gl.bindBuffer(gl.ARRAY_BUFFER, resource.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data || new Float32Array(0), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    resource.vertexCount = vertexCount;
    return resource;
  }

  // Texture array for textured voxel blocks. All layers share layerSize so a
  // single sampler2DArray lookup handles top/side/bottom/all face tiles.
  let voxelTextureArray = null;
  let voxelTextureVersion = -1;
  let voxelTextureLayerFrames = [];
  let dummyVoxelTexture = null;
  function makeVoxelTextureArray(set) {
    const layers = set?.layers || [];
    const size = Math.max(1, Number(set?.layerSize) || 1);
    const depth = Math.max(1, layers.length);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    const data = new Uint8Array(size * size * 4 * depth);
    if (layers.length) {
      for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        if (layer?.data?.length === size * size * 4) data.set(layer.data, i * size * size * 4);
      }
    } else {
      data.fill(255);
    }
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, size, size, depth, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    return texture;
  }
  function ensureDummyVoxelTexture() {
    if (!dummyVoxelTexture) dummyVoxelTexture = makeVoxelTextureArray(null);
    return dummyVoxelTexture;
  }
  function setVoxelTextures(set) {
    const version = Number(set?.version) || 0;
    const layers = set?.layers || [];
    if (voxelTextureArray && version === voxelTextureVersion) {
      if (!layers.length || voxelTextureLayerFrames.length !== layers.length) return;
      let dirty = false;
      for (let i = 0; i < layers.length; i++) {
        if ((layers[i]?.currentFrame ?? 0) !== voxelTextureLayerFrames[i]) { dirty = true; break; }
      }
      if (!dirty) return;
      const size = Math.max(1, Number(set?.layerSize) || 1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, voxelTextureArray);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        const frame = layer?.currentFrame ?? 0;
        if (frame === voxelTextureLayerFrames[i]) continue;
        if (layer?.data?.length === size * size * 4) {
          gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, layer.data);
        }
        voxelTextureLayerFrames[i] = frame;
      }
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      return;
    }
    if (!layers.length) {
      voxelTextureVersion = version;
      voxelTextureLayerFrames = [];
      return;
    }
    if (voxelTextureArray) gl.deleteTexture(voxelTextureArray);
    voxelTextureArray = makeVoxelTextureArray(set);
    voxelTextureVersion = version;
    voxelTextureLayerFrames = layers.map((layer) => layer?.currentFrame ?? 0);
  }

  const rayVolumes = new Map();
  let dummyRayVolume = null;
  function ensureDummyRayVolume() {
    if (dummyRayVolume) return dummyRayVolume;
    dummyRayVolume = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, dummyRayVolume);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return dummyRayVolume;
  }
  function ensureRayVolumeTexture(object) {
    const data = object?.raytrace?.data;
    if (!data || !(data.width > 0 && data.height > 0 && data.depth > 0)) return null;
    const id = object.objectId || 'voxel';
    const key = `${id}|${object.raytrace.key}`;
    const cached = rayVolumes.get(id);
    if (cached && cached.key === key && cached.width === data.width && cached.height === data.height && cached.depth === data.depth) {
      return cached;
    }
    if (cached?.texture) gl.deleteTexture(cached.texture);
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(
      gl.TEXTURE_3D, 0, gl.RGBA8,
      data.width, data.height, data.depth, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, data.data,
    );
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    const record = {
      key, texture,
      width: data.width, height: data.height, depth: data.depth,
      occupied: data.occupied || 0, emissive: data.emissive || 0,
    };
    rayVolumes.set(id, record);
    return record;
  }

  function ensurePreviewTarget(width, height) {
    if (previewTarget && previewTarget.width === width && previewTarget.height === height) return previewTarget;
    if (previewTarget) {
      gl.deleteFramebuffer(previewTarget.fbo);
      gl.deleteRenderbuffer(previewTarget.depth);
      gl.deleteTexture(previewTarget.texture);
      previewTarget = null;
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, width, height);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    previewTarget = { fbo, texture, depth, width, height };
    return previewTarget;
  }

  function ensureBlitProgram() {
    if (blitProgramEntry) return blitProgramEntry;
    const program = linkProgram(BLIT_VERTEX_SOURCE, BLIT_FRAGMENT_SOURCE);
    blitProgramEntry = { program, texture: gl.getUniformLocation(program, 'u_texture') };
    return blitProgramEntry;
  }

  function ensureFisheyeProgram() {
    if (fisheyeProgramEntry) return fisheyeProgramEntry;
    const program = linkProgram(BLIT_VERTEX_SOURCE, FISHEYE_FRAGMENT_SOURCE);
    fisheyeProgramEntry = {
      program,
      cube: gl.getUniformLocation(program, 'u_cube'),
      region: gl.getUniformLocation(program, 'u_region'),
      halfFov: gl.getUniformLocation(program, 'u_half_fov'),
      warp: gl.getUniformLocation(program, 'u_warp'),
    };
    return fisheyeProgramEntry;
  }

  function ensureFisheyeTarget(size) {
    if (fisheyeTarget && fisheyeTarget.size === size) return fisheyeTarget;
    if (fisheyeTarget) {
      gl.deleteFramebuffer(fisheyeTarget.fbo);
      gl.deleteRenderbuffer(fisheyeTarget.depth);
      gl.deleteTexture(fisheyeTarget.texture);
      fisheyeTarget = null;
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
    for (let face = 0; face < 6; face += 1) {
      gl.texImage2D(
        gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, 0, gl.RGBA8, size, size, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, null,
      );
    }
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, size, size);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    if (!complete) throw new Error('fisheye cubemap framebuffer is incomplete');
    fisheyeTarget = { size, texture, depth, fbo };
    return fisheyeTarget;
  }

  // Cube face size from the lens angular density: the fisheye disc radius is
  // min(width,height)/2 and its rim spans rimAngle = A + warp * (PI - A)
  // radians, so 1:1 angular sampling needs radius * (PI/2) / rimAngle per
  // 90-degree face. renderScale < 1 lowers the radius by sqrt(scale).
  function fisheyeCubeSize(camera, width, height, renderScale = 1) {
    const halfFov = Math.max(1e-4, Math.min(Math.PI / 2 - 1e-4, (Number(camera.fov) || 60) * Math.PI / 360));
    const warpValue = Math.max(0, Math.min(1, Number(camera.warp) || 0));
    const rimAngle = warpValue > 0.999999
      ? Math.PI
      : (warpValue < 1e-6 ? halfFov : halfFov + warpValue * (Math.PI - halfFov));
    const requestedScale = Math.max(0.2, Math.min(1, Number(renderScale) || 1));
    const radiusPx = Math.min(width, height) * 0.5 * Math.sqrt(requestedScale);
    return Math.max(128, Math.min(1024,
      Math.round(radiusPx * (Math.PI * 0.5) / Math.max(0.05, rimAngle))));
  }

  // Composite the six cube faces into the fisheye disc with the exact inverse
  // radial formula from engine/src/camera.js.
  function drawFisheyeComposite(cube, camera, width, height, viewport, clear) {
    const vp = viewport || { x: 0, y: 0, width, height };
    const vx = vp.x ?? 0;
    const vy = vp.y ?? 0;
    const vw = vp.width ?? vp.w ?? width;
    const vh = vp.height ?? vp.h ?? height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(vx, vy, vw, vh);
    gl.depthMask(true);
    gl.colorMask(true, true, true, true);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    const fisheyeProgram = ensureFisheyeProgram();
    gl.useProgram(fisheyeProgram.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube.texture);
    gl.uniform1i(fisheyeProgram.cube, 0);
    gl.uniform4f(fisheyeProgram.region, vx, vy, vw, vh);
    gl.uniform1f(
      fisheyeProgram.halfFov,
      Math.max(1e-4, Math.min(Math.PI / 2 - 1e-4, (Number(camera.fov) || 60) * Math.PI / 360)),
    );
    gl.uniform1f(fisheyeProgram.warp, Math.max(0, Math.min(1, Number(camera.warp) || 0)));
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  function deleteMesh(resource) {
    if (!resource) return;
    gl.deleteBuffer(resource.buffer);
    gl.deleteVertexArray(resource.vao);
    resource.vertexCount = 0;
  }

  function uploadTexture(raster, bitmap = null) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (bitmap) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    } else {
      gl.texImage2D(
        gl.TEXTURE_2D, 0, gl.RGBA,
        raster.texWidth ?? raster.width, raster.texHeight ?? raster.height, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, raster.data,
      );
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Upload a pre-rasterised image to a fresh texture (retained part layers). */
  function uploadImage(image) {
    if (!image?.data) return null;
    return uploadTexture(image);
  }

  function deleteTexture(resource) {
    if (!resource?.texture) return;
    gl.deleteTexture(resource.texture);
    resource.texture = null;
  }

  /** Replace an existing texture's pixels (animated parts keep one texture). */
  function updateTexture(resource, raster) {
    if (!resource?.texture || !raster?.data) return false;
    gl.bindTexture(gl.TEXTURE_2D, resource.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA,
      raster.texWidth ?? raster.width, raster.texHeight ?? raster.height, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, raster.data,
    );
    return true;
  }

  function prepareSvg({ flat, texWidth, texHeight, width, height, transforms = null }) {
    const started = performance.now();
    const result = renderFrame(flat, {
      transforms: transforms || undefined,
      width: texWidth,
      height: texHeight,
      background: null,
    });
    const texture = uploadTexture(result.image);
    const bakeMs = performance.now() - started;
    state.bakeMs += bakeMs;
    return Promise.resolve({
      width,
      height,
      texWidth,
      texHeight,
      texture,
      image: result.image,
      mode: 'baked',
      bakeMs,
      reasons: [],
    });
  }

  function prepareRaster({ bitmap, width, height }) {
    return Promise.resolve({
      width,
      height,
      texWidth: width,
      texHeight: height,
      texture: uploadTexture(null, bitmap),
      image: bitmap ? null : null,
      mode: 'raster',
      bakeMs: 0,
      reasons: [],
    });
  }

  function prepareSolid({ color, width, height }) {
    const data = new Uint8ClampedArray(4 * 4);
    for (let index = 0; index < data.length; index += 4) {
      data[index] = color[0];
      data[index + 1] = color[1];
      data[index + 2] = color[2];
      data[index + 3] = 255;
    }
    return Promise.resolve({
      width,
      height,
      texWidth: 2,
      texHeight: 2,
      texture: uploadTexture({ texWidth: 2, texHeight: 2, data }),
      image: { width: 2, height: 2, data },
      mode: 'solid',
      bakeMs: 0,
      reasons: [],
    });
  }

  function createObject() {
    return null;
  }

  function ensureCameraEffectVao() {
    if (cameraEffectVao) return cameraEffectVao;
    cameraEffectBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cameraEffectBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    cameraEffectVao = gl.createVertexArray();
    gl.bindVertexArray(cameraEffectVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cameraEffectBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return cameraEffectVao;
  }
  function ensureCameraEffectProgram(source) {
    if (cameraEffectProgram && cameraEffectSource === source) return true;
    if (!source) return false;
    // The editor canvas uses straight alpha; keep fully transparent output
    // pixels at zero RGB so browser compositing never treats an inverted
    // invisible background as opaque black. When a workspace background canvas
    // is supplied, sample it behind the rendered scene so effects see the same
    // full-frame image as the old 2D overlay path.
    const bgHelper = `uniform sampler2D u_camera_bg;
uniform int u_camera_bg_enabled;
uniform vec2 u_camera_bg_size;
vec4 cameraFrame(vec2 uv) {
  vec4 src = texture(u_camera_image, uv);
  if (u_camera_bg_enabled == 0) return src;
  vec4 bg = texture(u_camera_bg, gl_FragCoord.xy / max(u_camera_bg_size, vec2(1.0)));
  return vec4(src.rgb * src.a + bg.rgb * (1.0 - src.a), 1.0);
}`;
    const compiledSource = source
      .replace(/texture\(u_camera_image,/g, 'cameraFrame(')
      .replace('uniform float u_time;', `uniform float u_time;\n${bgHelper}`)
      .replace(
        'outColor = vec4(color, alpha);',
        'outColor = alpha <= 0.0 ? vec4(0.0) : vec4(color, alpha);',
      );
    if (cameraEffectProgram) gl.deleteProgram(cameraEffectProgram);
    cameraEffectProgram = null;
    const vertex = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vertex, `#version 300 es
      in vec2 a_position;
      out vec2 v_uv;
      void main() {
        v_uv = a_position * 0.5 + 0.5;
        gl_Position = vec4(a_position, 0.0, 1.0);
      }`);
    gl.compileShader(vertex);
    const fragment = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fragment, compiledSource);
    gl.compileShader(fragment);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, 'a_position');
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('camera graph shader failed', gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      cameraEffectSource = '';
      return false;
    }
    cameraEffectProgram = program;
    cameraEffectSource = source;
    cameraEffectLocations = {
      cameraImage: gl.getUniformLocation(program, 'u_camera_image'),
      time: gl.getUniformLocation(program, 'u_time'),
      cameraBg: gl.getUniformLocation(program, 'u_camera_bg'),
      cameraBgEnabled: gl.getUniformLocation(program, 'u_camera_bg_enabled'),
      cameraBgSize: gl.getUniformLocation(program, 'u_camera_bg_size'),
    };
    gl.useProgram(program);
    gl.uniform1i(cameraEffectLocations.cameraImage, 0);
    if (cameraEffectLocations.cameraBg != null) gl.uniform1i(cameraEffectLocations.cameraBg, 5);
    gl.useProgram(program);
    return true;
  }
  function ensureCameraEffectTarget(renderWidth, renderHeight) {
    if (cameraEffectTarget
      && cameraEffectTarget.width === renderWidth
      && cameraEffectTarget.height === renderHeight) return cameraEffectTarget;
    if (cameraEffectTarget) {
      gl.deleteFramebuffer(cameraEffectTarget.fbo);
      gl.deleteRenderbuffer(cameraEffectTarget.depth);
      gl.deleteTexture(cameraEffectTarget.texture);
      cameraEffectTarget = null;
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, renderWidth, renderHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, renderWidth, renderHeight);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    cameraEffectTarget = { fbo, texture, depth, width: renderWidth, height: renderHeight };
    return cameraEffectTarget;
  }
  function ensureCameraEffectPreviewTarget(width, height) {
    if (cameraEffectPreviewTarget
      && cameraEffectPreviewTarget.width === width
      && cameraEffectPreviewTarget.height === height) return cameraEffectPreviewTarget;
    if (cameraEffectPreviewTarget) {
      gl.deleteFramebuffer(cameraEffectPreviewTarget.fbo);
      gl.deleteTexture(cameraEffectPreviewTarget.texture);
      cameraEffectPreviewTarget = null;
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    cameraEffectPreviewTarget = { fbo, texture, width, height };
    return cameraEffectPreviewTarget;
  }

  function render({ objects, view, camera, width, height, viewport = null, flipY = false, clearColor = null, lighting = null, cameraPos = null, depthTest = false, shaderPack = null, voxelTextures = null, raytracing = null, renderScale = 1, cameraEffect = null }) {
    const started = performance.now();
    if (shaderPack?.pack && camera.lens !== 'fisheye') {
      if (!shaderPackRenderer) shaderPackRenderer = createShaderPackRenderer(gl);
      try {
        const packed = shaderPackRenderer.render({
          objects, view, camera, width, height, viewport, flipY, clearColor,
          lighting, cameraPos, voxelTextures, shaderPack, renderScale, time: shaderPack.time,
        });
        if (packed?.ok) {
          packState.info = packed.info || null;
          packState.error = null;
          state.drawCalls = packed.drawCalls || 0;
          state.frameMs = Number(packed.frameMs) || 0;
          state.shaderPack = packState.info;
          state.shaderPackError = null;
          return { drawCalls: packed.drawCalls || 0, frameMs: state.frameMs, shaderPack: packState.info };
        }
        packState.error = packed?.error || 'shader pack did not render';
      } catch (error) {
        packState.error = String(error?.message || error);
      }
      // Fall through to the standard retained renderer so a pack that fails
      // to compile or link still displays the scene and reports the reason.
      state.shaderPack = null;
      state.shaderPackError = packState.error;
    } else if (!shaderPack?.pack) {
      packState.info = null;
      packState.error = null;
      state.shaderPack = null;
      state.shaderPackError = null;
    }
    if (Array.isArray(clearColor) && clearColor.length >= 4) {
      gl.clearColor(Number(clearColor[0]) || 0, Number(clearColor[1]) || 0, Number(clearColor[2]) || 0, Number(clearColor[3]) || 0);
    }
    const fisheyeLens = camera.lens === 'fisheye';
    const fisheyeWarp = Math.max(0, Math.min(1, Number(camera.warp) || 0));
    // 0% fisheye is a rectilinear perspective whose focal fits the short screen
    // dimension (`engine/src/camera.js`: radius = min(cx, cy), tan(A)). The
    // six-face cube path at warp 0 asked for ~1024 px faces to match the rim
    // angular density and cost ~170 ms/frame on SwiftShader, so route warp 0
    // through the single perspective pass with the equivalent horizontal FOV:
    // tan(fovEff/2) = (width / min(width,height)) * tan(fov/2).
    const fisheye = fisheyeLens && fisheyeWarp > 1e-6;
    // Shader packs still need the six-face pass even at warp 0 so the pack
    // pipeline sees per-face history buffers.
    const fisheyeCube = fisheye || (fisheyeLens && Boolean(shaderPack?.pack));
    const requestedScale = Math.max(0.2, Math.min(1, Number(renderScale) || 1));
    // The cube-map fisheye path renders six faces and samples them per pixel;
    // a scaled ray-preview target does not apply there.
    const usingRayPreview = !fisheye && Boolean(raytracing?.enabled) && requestedScale < 0.999;
    const renderWidth = usingRayPreview ? Math.max(1, Math.round(width * requestedScale)) : width;
    const renderHeight = usingRayPreview ? Math.max(1, Math.round(height * requestedScale)) : height;
    let effectiveCamera = camera;
    if (fisheyeLens && !fisheye) {
      const halfAngle = Math.max(1e-4, Math.min(Math.PI / 2 - 1e-4, (Number(camera.fov) || 60) * Math.PI / 360));
      const aspectScale = renderWidth / Math.max(1, Math.min(renderWidth, renderHeight));
      const effectiveFov = 2 * Math.atan(aspectScale * Math.tan(halfAngle)) * 180 / Math.PI;
      effectiveCamera = { ...camera, lens: 'perspective', fov: effectiveFov };
    }
    const cameraEffectActive = Boolean(cameraEffect?.shader && !fisheyeLens && !usingRayPreview
      && ensureCameraEffectProgram(cameraEffect.shader));
    let effectPreview = null;
    const focal = renderWidth / (2 * Math.tan((effectiveCamera.fov * Math.PI) / 360));
    const orthoScale = renderHeight / Math.max(camera.orthoHeight, 1e-6);
    // Mutable per-pass values: the fisheye cubemap pass swaps in each face
    // camera while reusing the same object list and programs.
    let currentView = view;
    let currentCamera = effectiveCamera;
    let currentRenderWidth = renderWidth;
    let currentRenderHeight = renderHeight;
    let currentFocal = focal;
    let currentOrthoScale = orthoScale;
    let currentFlipY = flipY;
    let currentFrontFaceCW = true;
    const preparedLighting = lightingUniforms(lighting);
    const raytraceRequested = Boolean(raytracing?.enabled);
    const rtShadows = raytraceRequested && raytracing.shadows !== false;
    const rtReflections = raytraceRequested && raytracing.reflections !== false;
    const raytraceStats = raytraceRequested
      ? { enabled: true, mode: 'webgl2', shadows: rtShadows, reflections: rtReflections, volumes: 0, draws: 0, voxels: 0, emissiveVoxels: 0 }
      : null;
    const liveRayIds = new Set();
    const rayVolumeSeen = new Set();
    const rayLightSource = Array.isArray(raytracing?.lightDir) ? raytracing.lightDir : [0.45, 0.82, 0.36];
    const rayLightLength = Math.hypot(rayLightSource[0], rayLightSource[1], rayLightSource[2]) || 1;
    const rayLightDir = [
      rayLightSource[0] / rayLightLength,
      rayLightSource[1] / rayLightLength,
      rayLightSource[2] / rayLightLength,
    ];
    const useLit = preparedLighting.enabled === 1 || raytraceRequested;
    if (useLit) ensureLightingPrograms();
    const resolvedCameraPos = cameraPos || camera.position || [0, 0, 0];
    let activeKind = null;
    function useKind(kind, lit = useLit, shadow = false) {
      const litPass = Boolean(lit && useLit);
      const shadowPass = litPass && shadow && !kind.startsWith('mesh-');
      const key = `${litPass ? 'lit:' : ''}${shadowPass ? 'shadow:' : ''}${kind}`;
      if (activeKind === key) return;
      activeKind = key;
      const isMesh = kind.startsWith('mesh-');
      const meshTable = litPass ? meshLitPrograms : meshPrograms;
      const meshEntry = isMesh ? meshTable[kind.slice(5)] : null;
      const target = isMesh ? meshEntry.program : (shadowPass ? shadowProgram : (litPass ? litProgram : program));
      const targetUniforms = isMesh ? meshEntry.uniforms : (shadowPass ? shadowUniforms : (litPass ? litUniforms : uniforms));
      gl.useProgram(target);
      gl.uniformMatrix4fv(targetUniforms.view, false, new Float32Array(currentView));
      gl.uniform2f(targetUniforms.viewport, currentRenderWidth, currentRenderHeight);
      gl.uniform1f(targetUniforms.focal, currentFocal);
      gl.uniform1f(targetUniforms.orthoScale, currentOrthoScale);
      gl.uniform1i(targetUniforms.ortho, currentCamera.lens === 'orthographic' ? 1 : 0);
      if (targetUniforms.fisheye != null) gl.uniform1i(targetUniforms.fisheye, currentCamera.lens === 'fisheye' ? 1 : 0);
      if (targetUniforms.fisheyeWarp != null) gl.uniform1f(targetUniforms.fisheyeWarp, Math.max(0, Math.min(1, Number(currentCamera.warp) || 0)));
      if (targetUniforms.fisheyeHalfFov != null) {
        gl.uniform1f(targetUniforms.fisheyeHalfFov, Math.max(1e-4, Math.min(Math.PI / 2 - 1e-4, (Number(currentCamera.fov) || 60) * Math.PI / 360)));
      }
      if (targetUniforms.fisheyeFar != null) gl.uniform1f(targetUniforms.fisheyeFar, Math.max(2, Number(currentCamera.fisheyeFar) || 512));
      gl.uniform1f(targetUniforms.near, 0.05);
      gl.uniform1f(targetUniforms.far, 100000);
      if (!isMesh) gl.uniform1i(targetUniforms.flipY, currentFlipY ? 1 : 0);
      if (targetUniforms.lightingEnabled != null) {
        gl.uniform1i(targetUniforms.lightingEnabled, preparedLighting.enabled);
        if (targetUniforms.shadowSecond != null) {
          gl.uniform1i(targetUniforms.shadowSecond, preparedLighting.lightCount > 4 ? 1 : 0);
        }
        gl.uniform1i(targetUniforms.envEnabled, preparedLighting.envEnabled);
        gl.uniform1f(targetUniforms.exposure, preparedLighting.exposure);
        gl.uniform3fv(targetUniforms.ambient, preparedLighting.ambient);
        gl.uniform3fv(targetUniforms.envSH, preparedLighting.env);
        gl.uniform1i(targetUniforms.lightCount, preparedLighting.lightCount);
        gl.uniform3fv(targetUniforms.lightPos, preparedLighting.pos);
        gl.uniform3fv(targetUniforms.lightDir, preparedLighting.dir);
        gl.uniform3fv(targetUniforms.lightColor, preparedLighting.color);
        gl.uniform4fv(targetUniforms.lightParams, preparedLighting.params);
        if (targetUniforms.lightShadowOnly != null) {
          gl.uniform1fv(targetUniforms.lightShadowOnly, preparedLighting.shadowOnly);
        }
        gl.uniform3fv(targetUniforms.cameraPos, resolvedCameraPos);
      }
      if (targetUniforms.roughness != null) gl.uniform1f(targetUniforms.roughness, 0.55);
      if (targetUniforms.metallic != null) gl.uniform1f(targetUniforms.metallic, 0);
      if (targetUniforms.emission != null) gl.uniform3fv(targetUniforms.emission, [0, 0, 0]);
      if (isMesh) {
        if (targetUniforms.voxelTextures != null) gl.uniform1i(targetUniforms.voxelTextures, 1);
        // Depth-test the band without writing blending state: the walls are
        // opaque samples and the near wall must win regardless of contour
        // order (the CPU path stable-sorts quads far to near every frame, which
        // a retained mesh cannot do without a per-camera rebuild).
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(depthTest ? gl.LEQUAL : gl.LESS);
        gl.depthMask(true);
        // Color meshes do not set material uniforms; give the shared vertex
        // shader benign defaults so v_matuv stays finite and cheap.
        if (targetUniforms.materialTileSize != null) gl.uniform1f(targetUniforms.materialTileSize, 100);
        if (targetUniforms.rotCos != null) gl.uniform1f(targetUniforms.rotCos, 1);
        if (targetUniforms.rotSin != null) gl.uniform1f(targetUniforms.rotSin, 0);
      } else if (depthTest) {
        // Scene-editor depth mode: textured quads depth-test against solid
        // meshes already drawn (floor, voxel, cube) but do not write depth.
        // Coplanar SVG part quads would otherwise z-fight against each other
        // and cut seams through the character; painter order inside one object
        // (and between quad objects sorted far-to-near) still composites them.
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
      } else {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
      }
    }
    function drawObjectsPass() {
      state.drawCalls = 0;
      let lastPriority = null;
      for (const object of objects) {
      if (depthTest) {
        const priority = Number(object.priority) || 0;
        if (lastPriority === null || priority !== lastPriority) {
          // renderPriority stays a whole-object override: each priority group
          // starts with a fresh depth buffer so a higher-priority object still
          // paints over nearer lower-priority geometry. gl.clear needs the
          // depth write mask enabled or it clears nothing.
          gl.depthMask(true);
          gl.clear(gl.DEPTH_BUFFER_BIT);
          lastPriority = priority;
        }
      }
      if (object.mesh) {
        const preset = object.material
          ? (object.material.preset === 'grid'
            ? 'grid'
            : (object.material.preset === 'triplanar' ? 'triplanar' : 'checker'))
          : 'color';
        // Opaque meshes write alpha 1; skipping the blend unit saves a per-pixel
        // read-modify-write on large material floors (software GL measured ~1.5x
        // faster). Semi-transparent meshes keep blending, and translucent voxel
        // groups blend against the opaque depth buffer without writing depth.
        const wantsBlend = object.blend === true || (Number(object.opacity ?? 1)) < 0.999;
        if (object.cull === true && currentCamera.lens !== 'fisheye') {
          gl.enable(gl.CULL_FACE);
          gl.cullFace(gl.BACK);
          // Voxel face corners are authored outward in a y-down user-space
          // convention; the retained camera maps view +Y to window +Y, so the
          // front faces arrive clockwise and the default CCW front face was
          // culling the visible shell instead of the hidden back faces.
          gl.frontFace(currentFrontFaceCW ? gl.CW : gl.CCW);
        } else {
          gl.disable(gl.CULL_FACE);
        }
        // An object with Disable lighting on draws through the unlit program
        // even while the rest of the scene is lit: same editor-style output,
        // while still sharing this pass's depth buffer, priority groups and
        // draw order.
        const objectLit = useLit && object.lighting?.enabled !== false;
        useKind(`mesh-${preset}`, objectLit);
        gl.enable(gl.DEPTH_TEST);
        // Voxel overlays (grass side fringe) are coplanar with their base
        // face and drawn immediately after it; LEQUAL lets the overlay pass.
        gl.depthFunc(object.voxel || depthTest ? gl.LEQUAL : gl.LESS);
        const meshUniforms = (objectLit ? meshLitPrograms : meshPrograms)[preset].uniforms;
        // Without cross-object depth mode each band is depth-sorted against
        // itself only. In scene-editor depthTest mode objects in the same
        // priority group share the depth buffer (cleared per priority group).
        if (!depthTest) gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.bindVertexArray(object.mesh.vao);
        if (wantsBlend) gl.enable(gl.BLEND);
        else gl.disable(gl.BLEND);
        gl.depthMask(object.depthWrite === false ? false : true);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, voxelTextureArray || ensureDummyVoxelTexture());
        gl.activeTexture(gl.TEXTURE0);
        gl.uniformMatrix4fv(meshUniforms.model, false, new Float32Array(object.model));
        gl.uniform1f(meshUniforms.opacity, object.opacity);
        if (meshUniforms.roughness != null) gl.uniform1f(meshUniforms.roughness, object.lighting?.roughness ?? 0.55);
        if (meshUniforms.metallic != null) gl.uniform1f(meshUniforms.metallic, object.lighting?.metallic ?? 0);
        if (meshUniforms.emission != null) gl.uniform3fv(meshUniforms.emission, object.lighting?.emission || [0, 0, 0]);
        if (meshUniforms.voxelOutlineMode != null) gl.uniform1f(meshUniforms.voxelOutlineMode, Number(object.voxelOutlineMode) || 0);
        if (meshUniforms.voxelOutlineWidth != null) gl.uniform1f(meshUniforms.voxelOutlineWidth, Number(object.voxelOutlineWidth) || 1.3);
        if (meshUniforms.voxelCellSize != null) gl.uniform1f(meshUniforms.voxelCellSize, Math.max(1e-4, Number(object.voxelCellSize) || 1));
        if (meshUniforms.voxelHalfExtent != null) gl.uniform3fv(meshUniforms.voxelHalfExtent, object.voxelHalfExtent || [0, 0, 0]);
        if (meshUniforms.voxelMesh != null) gl.uniform1f(meshUniforms.voxelMesh, object.voxel ? 1 : 0);
        if (meshUniforms.voxelTextured != null) gl.uniform1f(meshUniforms.voxelTextured, object.voxelTextured ? 1 : 0);
        if (meshUniforms.voxelAlphaMode != null) gl.uniform1f(meshUniforms.voxelAlphaMode, Number(object.voxelAlphaMode) || 0);
        if (meshUniforms.rayVolume != null) {
          const rayTexture = raytraceRequested && object.voxel && object.raytrace?.data
            ? ensureRayVolumeTexture(object)
            : null;
          if (rayTexture) {
            liveRayIds.add(object.objectId || 'voxel');
            if (!rayVolumeSeen.has(object.raytrace.key)) {
              rayVolumeSeen.add(object.raytrace.key);
              raytraceStats.volumes += 1;
              raytraceStats.voxels = Math.max(raytraceStats.voxels, rayTexture.occupied);
              raytraceStats.emissiveVoxels = Math.max(raytraceStats.emissiveVoxels, rayTexture.emissive);
            }
          }
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_3D, rayTexture ? rayTexture.texture : ensureDummyRayVolume());
          gl.uniform1i(meshUniforms.rayVolume, 2);
          if (meshUniforms.rayEnabled != null) gl.uniform1i(meshUniforms.rayEnabled, rayTexture ? 1 : 0);
          if (meshUniforms.rayShadows != null) gl.uniform1i(meshUniforms.rayShadows, rayTexture && rtShadows ? 1 : 0);
          if (meshUniforms.rayReflections != null) gl.uniform1i(meshUniforms.rayReflections, rayTexture && rtReflections ? 1 : 0);
          if (meshUniforms.rayPreview != null) gl.uniform1i(meshUniforms.rayPreview, (Number(renderScale) < 0.999 || raytracing?.preview === true) ? 1 : 0);
          if (meshUniforms.rayDims != null) gl.uniform3fv(meshUniforms.rayDims, rayTexture ? [rayTexture.width, rayTexture.height, rayTexture.depth] : [0, 0, 0]);
          if (meshUniforms.rayLightDir != null) gl.uniform3fv(meshUniforms.rayLightDir, rayLightDir);
          if (meshUniforms.rayInvModel != null) {
            const inverse = rayTexture
              ? (invertMatrix(object.model) || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
              : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
            gl.uniformMatrix4fv(meshUniforms.rayInvModel, false, new Float32Array(inverse));
          }
        }
        if (meshUniforms.lightCount != null) {
          // Voxel surfaces get their emitters from the flood-fill light field,
          // not from the shared point-light array; non-voxel objects still
          // receive those emitters as ordinary world point lights.
          gl.uniform1i(
            meshUniforms.lightCount,
            object.voxel && preparedLighting.baseLightCount != null
              ? preparedLighting.baseLightCount
              : preparedLighting.lightCount,
          );
        }
        if (object.material) {
          const colours = materialColors(object.material);
          const angle = (Number(object.material.rotation) || 0) * Math.PI / 180;
          gl.uniform1f(meshUniforms.materialTileSize, Math.max(1e-4, Number(object.material.tileSize) || 100));
          gl.uniform1f(meshUniforms.rotCos, Math.cos(angle));
          gl.uniform1f(meshUniforms.rotSin, Math.sin(angle));
          gl.uniform3fv(meshUniforms.materialColorA, colours.a);
          gl.uniform3fv(meshUniforms.materialColorB, colours.b);
          gl.uniform3fv(meshUniforms.materialAccent, colours.accent);
        }
        gl.drawArrays(gl.TRIANGLES, 0, object.mesh.vertexCount);
        if (raytraceStats && meshUniforms.rayVolume != null && raytraceRequested && object.voxel && object.raytrace?.data) {
          raytraceStats.draws += 1;
        }
      } else {
        gl.disable(gl.CULL_FACE);
        const objectLit = useLit && object.lighting?.enabled !== false;
        const useShadow = objectLit && Boolean(object.shadowMap);
        if (useShadow) ensureShadowProgram();
        useKind('textured', objectLit, useShadow);
        const quadUniforms = useShadow ? shadowUniforms : (objectLit ? litUniforms : uniforms);
        if (depthTest) {
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.LEQUAL);
          // Opaque quads write depth so non-parallel/intersecting planes (and
          // quads crossing solid meshes) resolve per pixel in the shared depth
          // buffer instead of forcing the whole scene onto the CPU compositor.
          // Transparent quads and zero-alpha texels stay out of the depth pass.
          gl.depthMask(object.depthWrite === true);
        }
        gl.enable(gl.BLEND);
        const grid = useShadow && Number(object.grid) > 1 ? ensureGridMesh(object.grid) : null;
        gl.bindVertexArray(grid ? grid.vao : vao);
        gl.uniformMatrix4fv(quadUniforms.model, false, new Float32Array(object.model));
        if (quadUniforms.lightCount != null) gl.uniform1i(quadUniforms.lightCount, preparedLighting.lightCount);
        gl.uniform1f(quadUniforms.opacity, object.opacity);
        gl.uniform1f(quadUniforms.alphaClip, 0);
        if (quadUniforms.roughness != null) gl.uniform1f(quadUniforms.roughness, object.lighting?.roughness ?? 0.55);
        if (quadUniforms.metallic != null) gl.uniform1f(quadUniforms.metallic, object.lighting?.metallic ?? 0);
        if (quadUniforms.emission != null) gl.uniform3fv(quadUniforms.emission, object.lighting?.emission || [0, 0, 0]);
        if (useShadow) {
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, object.shadowMap);
          gl.activeTexture(gl.TEXTURE4);
          gl.bindTexture(gl.TEXTURE_2D, object.shadowMap2 || object.shadowMap);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, object.resource.texture);
        if (grid) gl.drawElements(gl.TRIANGLES, grid.count, gl.UNSIGNED_SHORT, 0);
        else gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
        state.drawCalls += 1;
      }
    }

    function finalizeRender() {
      gl.bindVertexArray(null);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.useProgram(program);
      state.raytracing = raytraceStats;
      if (raytraceRequested) {
        for (const [id, record] of rayVolumes) {
          if (liveRayIds.has(id)) continue;
          if (record.texture) gl.deleteTexture(record.texture);
          rayVolumes.delete(id);
        }
      }
      state.frameMs = performance.now() - started;
      return {
        drawCalls: state.drawCalls, frameMs: state.frameMs,
        raytracing: state.raytracing, preview: effectPreview,
        cameraEffect: cameraEffectActive,
      };
    }

    if (fisheyeCube) {
      // Render the scene into six 90-degree cube faces, then reconstruct the
      // fisheye ray for every output pixel with the same inverse radial
      // formula as engine/src/camera.js. This avoids per-vertex radial
      // distortion on large quads and lets the perspective-correct rasterizer
      // handle depth, textures and translation/rotation on each face. Face
      // resolution comes from the lens angular density (fisheyeCubeSize).
      const cubeSize = fisheyeCubeSize(camera, width, height, requestedScale);
      const cube = ensureFisheyeTarget(cubeSize);
      const clear = Array.isArray(clearColor) && clearColor.length >= 4
        ? [Number(clearColor[0]) || 0, Number(clearColor[1]) || 0, Number(clearColor[2]) || 0, Number(clearColor[3]) || 0]
        : [0, 0, 0, 0];
      let faceDraws = 0;

      // Pack pipeline in fisheye: run the full pack (gbuffers, shadow,
      // deferred/composite/final) once per 90-degree cube face, then sample
      // the cube with the fisheye lens. Running the rectilinear pack once for
      // the fisheye view left BSL/Solas unapplied; per-face rendering keeps
      // its sky, deferred reflections and day/night tone in fisheye mode too.
      if (shaderPack?.pack) {
        if (!shaderPackRenderer) shaderPackRenderer = createShaderPackRenderer(gl);
        let packError = null;
        let packInfo = null;
        try {
          for (let face = 0; face < 6; face += 1) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, cube.fbo);
            gl.framebufferTexture2D(
              gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
              gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, cube.texture, 0,
            );
            const packed = shaderPackRenderer.render({
              objects,
              view: cubeFaceView(view, face),
              camera: { lens: 'perspective', fov: 90, orthoHeight: cube.size },
              width: cube.size,
              height: cube.size,
              viewport: { x: 0, y: 0, width: cube.size, height: cube.size },
              flipY,
              clearColor,
              lighting,
              cameraPos,
              voxelTextures,
              shaderPack,
              renderScale: 1,
              time: shaderPack.time,
              outputFramebuffer: cube.fbo,
              frontFaceCW: false,
              skipShadow: face > 0,
              historySlot: face + 1,
            });
            if (!packed?.ok) {
              packError = packed?.error || 'shader pack did not render';
              break;
            }
            faceDraws += packed.drawCalls || 0;
            if (face === 0) packInfo = packed.info || null;
          }
        } catch (error) {
          packError = String(error?.message || error);
        }
        if (!packError) {
          drawFisheyeComposite(cube, camera, width, height, viewport, clear);
          packState.info = packInfo;
          packState.error = null;
          state.shaderPack = packInfo;
          state.shaderPackError = null;
          state.drawCalls = faceDraws + 1;
          return finalizeRender();
        }
        // Pack failed: fall through to the retained cube-map path and report
        // the pack error through measure()/worldState().
        packState.info = null;
        packState.error = packError;
        state.shaderPack = null;
        state.shaderPackError = packError;
      }

      gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
      for (let face = 0; face < 6; face += 1) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, cube.fbo);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, cube.texture, 0,
        );
        gl.viewport(0, 0, cube.size, cube.size);
        gl.depthMask(true);
        gl.colorMask(true, true, true, true);
        gl.disable(gl.CULL_FACE);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        currentView = cubeFaceView(view, face);
        currentCamera = { lens: 'perspective', fov: 90, orthoHeight: cube.size, near: 0.05, far: 100000 };
        currentRenderWidth = cube.size;
        currentRenderHeight = cube.size;
        currentFocal = cube.size / 2;
        currentOrthoScale = 1;
        currentFlipY = flipY;
        currentFrontFaceCW = !cubeFaceReflects(face);
        activeKind = null;
        drawObjectsPass();
        faceDraws += state.drawCalls;
      }
      drawFisheyeComposite(cube, camera, width, height, viewport, clear);
      state.drawCalls = faceDraws + 1;
      return finalizeRender();
    }

    if (usingRayPreview) {
      const target = ensurePreviewTarget(renderWidth, renderHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.viewport(0, 0, renderWidth, renderHeight);
    } else if (cameraEffectActive) {
      const target = ensureCameraEffectTarget(renderWidth, renderHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.viewport(0, 0, renderWidth, renderHeight);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (viewport) {
        gl.viewport(viewport.x ?? 0, viewport.y ?? 0, viewport.width ?? viewport.w, viewport.height ?? viewport.h);
      } else {
        gl.viewport(0, 0, width, height);
      }
    }
    // The band mesh uses the depth test, so the depth buffer must be reset with
    // the colour buffer each frame. gl.clear honours depthMask: leaving it
    // false from the previous frame's textured quads skipped the depth clear
    // and let the old camera's depth reject the whole next frame.
    gl.depthMask(true);
    gl.colorMask(true, true, true, true);
    gl.disable(gl.CULL_FACE);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawObjectsPass();
    gl.bindVertexArray(null);
    if (cameraEffectActive && cameraEffectTarget) {
      if (cameraEffect.preview) {
        const pw = Math.max(1, Math.round(Number(cameraEffect.previewWidth) || 160));
        const ph = Math.max(1, Math.round((pw * renderHeight) / Math.max(1, renderWidth)));
        const preview = ensureCameraEffectPreviewTarget(pw, ph);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, cameraEffectTarget.fbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, preview.fbo);
        gl.blitFramebuffer(0, 0, renderWidth, renderHeight, 0, 0, pw, ph, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, preview.fbo);
        const flipped = new Uint8ClampedArray(pw * ph * 4);
        const raw = new Uint8Array(pw * ph * 4);
        gl.readPixels(0, 0, pw, ph, gl.RGBA, gl.UNSIGNED_BYTE, raw);
        for (let y = 0; y < ph; y++) {
          const src = (ph - 1 - y) * pw * 4;
          flipped.set(raw.subarray(src, src + pw * 4), y * pw * 4);
        }
        effectPreview = { width: pw, height: ph, data: flipped };
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const effectClear = Array.isArray(clearColor) && clearColor.length >= 4 ? clearColor : clear;
      gl.clearColor(Number(effectClear[0]) || 0, Number(effectClear[1]) || 0, Number(effectClear[2]) || 0, Number(effectClear[3]) || 0);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (viewport) {
        gl.viewport(viewport.x ?? 0, viewport.y ?? 0, viewport.width ?? viewport.w, viewport.height ?? viewport.h);
      } else {
        gl.viewport(0, 0, width, height);
      }
      gl.useProgram(cameraEffectProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cameraEffectTarget.texture);
      if (cameraEffectLocations.cameraImage != null) gl.uniform1i(cameraEffectLocations.cameraImage, 0);
      if (cameraEffectLocations.time != null) gl.uniform1f(cameraEffectLocations.time, Number(cameraEffect.time) || 0);
      let bgReady = false;
      const bgCanvas = cameraEffect.background || null;
      if (bgCanvas) {
        const sizeKey = `${bgCanvas.width}x${bgCanvas.height}`;
        if (!cameraEffectBgTexture) {
          cameraEffectBgTexture = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, cameraEffectBgTexture);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          cameraEffectBgSource = null;
        }
        if (cameraEffectBgSource !== bgCanvas || cameraEffectBgSize !== sizeKey) {
          gl.bindTexture(gl.TEXTURE_2D, cameraEffectBgTexture);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bgCanvas);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          cameraEffectBgSource = bgCanvas;
          cameraEffectBgSize = sizeKey;
        }
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, cameraEffectBgTexture);
        gl.activeTexture(gl.TEXTURE0);
        bgReady = true;
      }
      if (cameraEffectLocations.cameraBgEnabled != null) {
        gl.uniform1i(cameraEffectLocations.cameraBgEnabled, bgReady ? 1 : 0);
      }
      if (cameraEffectLocations.cameraBgSize != null) {
        gl.uniform2f(cameraEffectLocations.cameraBgSize, gl.drawingBufferWidth, gl.drawingBufferHeight);
      }
      gl.bindVertexArray(ensureCameraEffectVao());
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
      gl.useProgram(program);
      activeKind = null;
    }
    if (usingRayPreview && previewTarget) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const vp = viewport || { x: 0, y: 0, width, height };
      gl.viewport(vp.x ?? 0, vp.y ?? 0, vp.width ?? vp.w ?? width, vp.height ?? vp.h ?? height);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.colorMask(true, true, true, true);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const blit = ensureBlitProgram();
      gl.useProgram(blit.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, previewTarget.texture);
      gl.uniform1i(blit.texture, 0);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);
    }
    return finalizeRender();
  }

  function flush() {
    gl.finish();
    return Promise.resolve();
  }

  function measure() {
    return {
      drawCalls: state.drawCalls,
      frameMs: state.frameMs,
      bakeMs: state.bakeMs,
      gpuBakeMs: 0,
      cpuBakeMs: state.bakeMs,
      gpuVectorTextures: 0,
      bakedTextures: 0,
      vectorFills: 0,
      vectorSegments: 0,
      fallbackReasons: [],
      shaderPack: state.shaderPack || packState.info || null,
      shaderPackError: state.shaderPackError || packState.error || null,
      raytracing: state.raytracing || null,
      lost: false,
    };
  }

  function dispose() {
    try {
      for (const record of rayVolumes.values()) {
        if (record.texture) gl.deleteTexture(record.texture);
      }
      rayVolumes.clear();
      if (dummyRayVolume) gl.deleteTexture(dummyRayVolume);
      dummyRayVolume = null;
      if (previewTarget) {
        gl.deleteFramebuffer(previewTarget.fbo);
        gl.deleteRenderbuffer(previewTarget.depth);
        gl.deleteTexture(previewTarget.texture);
        previewTarget = null;
      }
      if (cameraEffectTarget) {
        gl.deleteFramebuffer(cameraEffectTarget.fbo);
        gl.deleteRenderbuffer(cameraEffectTarget.depth);
        gl.deleteTexture(cameraEffectTarget.texture);
        cameraEffectTarget = null;
      }
      if (cameraEffectPreviewTarget) {
        gl.deleteFramebuffer(cameraEffectPreviewTarget.fbo);
        gl.deleteTexture(cameraEffectPreviewTarget.texture);
        cameraEffectPreviewTarget = null;
      }
      if (cameraEffectProgram) {
        gl.deleteProgram(cameraEffectProgram);
        cameraEffectProgram = null;
        cameraEffectSource = '';
      }
      if (cameraEffectVao) {
        gl.deleteVertexArray(cameraEffectVao);
        cameraEffectVao = null;
      }
      if (cameraEffectBuffer) {
        gl.deleteBuffer(cameraEffectBuffer);
        cameraEffectBuffer = null;
      }
      if (cameraEffectBgTexture) {
        gl.deleteTexture(cameraEffectBgTexture);
        cameraEffectBgTexture = null;
        cameraEffectBgSource = null;
        cameraEffectBgSize = '';
      }
      if (blitProgramEntry) {
        gl.deleteProgram(blitProgramEntry.program);
        blitProgramEntry = null;
      }
      if (fisheyeTarget) {
        gl.deleteFramebuffer(fisheyeTarget.fbo);
        gl.deleteRenderbuffer(fisheyeTarget.depth);
        gl.deleteTexture(fisheyeTarget.texture);
        fisheyeTarget = null;
      }
      if (fisheyeProgramEntry) {
        gl.deleteProgram(fisheyeProgramEntry.program);
        fisheyeProgramEntry = null;
      }
      if (shaderPackRenderer) {
        shaderPackRenderer.dispose();
        shaderPackRenderer = null;
      }
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch {
      // Context may already be gone.
    }
  }

  return {
    kind: 'webgl2',
    prepareSvg,
    prepareRaster,
    prepareSolid,
    createMesh,
    createVoxelMesh,
    uploadMesh,
    setVoxelTextures,
    uploadPackedMesh,
    deleteMesh,
    updateTexture,
    uploadImage,
    deleteTexture,
    createObject,
    render,
    flush,
    measure,
    dispose,
  };
}
