// CPU oracle for the procedural material mesh path.
//
// This is deliberately a small z-buffered triangle rasterizer: it must sample
// the same world-space material function as the WebGL2 shader so parity tests
// measure the shader rather than two different pattern definitions. It is not
// the general SVG rasterizer.
import * as M4 from '../mat4.js';
import { prepareMaterial, evaluatePreparedInto } from '../material.js';
import {
  shadeSurface,
  srgbChannelToLinear,
  linearChannelToSrgb,
} from '../lighting.js';

function clipTriangleNear(vertices, near) {
  const out = [];
  for (let index = 0; index < vertices.length; index++) {
    const a = vertices[index];
    const b = vertices[(index + 1) % vertices.length];
    const ain = a.view[2] > near;
    const bin = b.view[2] > near;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (near - a.view[2]) / (b.view[2] - a.view[2]);
      out.push({
        world: a.world.map((value, axis) => value + (b.world[axis] - value) * t),
        normal: a.normal.map((value, axis) => value + (b.normal[axis] - value) * t),
        view: a.view.map((value, axis) => value + (b.view[axis] - value) * t),
        colour: a.colour
          ? a.colour.map((value, axis) => value + (b.colour[axis] - value) * t)
          : null,
      });
    }
  }
  return out;
}

function screenBarycentric(a, b, c, x, y) {
  const denominator = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  if (Math.abs(denominator) < 1e-12) return null;
  const inverse = 1 / denominator;
  const w0 = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) * inverse;
  const w1 = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) * inverse;
  const w2 = 1 - w0 - w1;
  if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) return null;
  return [w0, w1, w2];
}

export function renderMaterialMesh(mesh, {
  material,
  world = M4.identity(),
  camera,
  width,
  height,
  background = null,
  lighting = null,
}) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const data = new Uint8ClampedArray(w * h * 4);
  if (background) {
    for (let index = 0; index < data.length; index += 4) {
      data[index] = background[0] * 255;
      data[index + 1] = background[1] * 255;
      data[index + 2] = background[2] * 255;
      data[index + 3] = (background[3] ?? 1) * 255;
    }
  }
  const depth = new Float32Array(w * h).fill(Infinity);
  const prepared = material ? prepareMaterial(material) : null;
  const scratch = [0, 0, 0];
  const modelView = M4.multiply(camera.view, world);
  const worldMatrix = world;
  let cameraEye = camera.eye || null;
  if (!cameraEye) {
    const inverseView = M4.invert(camera.view);
    cameraEye = inverseView
      ? [inverseView[12], inverseView[13], inverseView[14]]
      : [0, 0, 1000];
  }
  const positions = mesh.positions;
  const normals = mesh.normals || new Float32Array(positions.length);
  const vertexCount = Math.floor(positions.length / 3);
  const transformed = [];
  for (let index = 0; index < vertexCount; index++) {
    const local = [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
    const worldPoint = M4.transformPoint(worldMatrix, local[0], local[1], local[2]);
    const view = M4.transformPoint(modelView, local[0], local[1], local[2]);
    const normal = M4.transformPoint(
      [worldMatrix[0], worldMatrix[1], worldMatrix[2], 0,
        worldMatrix[4], worldMatrix[5], worldMatrix[6], 0,
        worldMatrix[8], worldMatrix[9], worldMatrix[10], 0,
        0, 0, 0, 1],
      normals[index * 3], normals[index * 3 + 1], normals[index * 3 + 2],
    );
    const vertexColour = mesh.colors
      ? [mesh.colors[index * 4], mesh.colors[index * 4 + 1], mesh.colors[index * 4 + 2]]
      : null;
    transformed.push({ world: worldPoint, normal, view, colour: vertexColour });
  }
  const indices = mesh.indices || new Uint16Array(
    Array.from({ length: vertexCount / 3 }, (_, triangle) => triangle * 3)
      .flatMap((base) => [base, base + 1, base + 2]),
  );
  for (let index = 0; index < indices.length; index += 3) {
    let vertices = [transformed[indices[index]], transformed[indices[index + 1]], transformed[indices[index + 2]]]
      .filter(Boolean);
    if (vertices.length !== 3) continue;
    if (camera.nearClip !== false) {
      // projectView rejects z <= near, so clip an epsilon in front of it;
      // otherwise every clipped vertex projects to NaN and the triangle is
      // dropped (exposing other cube faces through the missing top face).
      const clipNear = camera.near + Math.max(1e-6, camera.near * 1e-4);
      vertices = clipTriangleNear(vertices, clipNear);
      if (vertices.length < 3) continue;
    }
    for (let fan = 1; fan < vertices.length - 1; fan++) {
      const triangle = [vertices[0], vertices[fan], vertices[fan + 1]];
      const projected = triangle.map((vertex) => {
        const point = camera.projectView(vertex.view[0], vertex.view[1], vertex.view[2]);
        return Number.isFinite(point[0]) && Number.isFinite(point[1])
          ? { x: point[0], y: point[1], z: vertex.view[2] }
          : null;
      });
      if (projected.some((point) => !point)) continue;
      const [a, b, c] = projected;
      const minX = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
      const maxX = Math.min(w - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
      const minY = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
      const maxY = Math.min(h - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
      const ax = a.x, ay = a.y, az = a.z;
      const bx = b.x, by = b.y, bz = b.z;
      const cx = c.x, cy = c.y, cz = c.z;
      const denominator = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(denominator) < 1e-12) continue;
      const invDen = 1 / denominator;
      const dw0dx = (by - cy) * invDen;
      const dw1dx = (cy - ay) * invDen;
      const v0 = triangle[0], v1 = triangle[1], v2 = triangle[2];
      const w0x = v0.world[0], w0y = v0.world[1], w0z = v0.world[2];
      const w1x = v1.world[0], w1y = v1.world[1], w1z = v1.world[2];
      const w2x = v2.world[0], w2y = v2.world[1], w2z = v2.world[2];
      const n0x = v0.normal[0], n0y = v0.normal[1], n0z = v0.normal[2];
      const n1x = v1.normal[0], n1y = v1.normal[1], n1z = v1.normal[2];
      const n2x = v2.normal[0], n2y = v2.normal[1], n2z = v2.normal[2];
      const c0 = v0.colour, c1 = v1.colour, c2 = v2.colour;
      const hasColour = Boolean(mesh.colors && c0 && c1 && c2);
      const useMaterial = Boolean(prepared);
      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5 - cy;
        const px = minX + 0.5 - cx;
        let w0 = ((by - cy) * px + (cx - bx) * py) * invDen;
        let w1 = ((cy - ay) * px + (ax - cx) * py) * invDen;
        for (let x = minX; x <= maxX; x++, w0 += dw0dx, w1 += dw1dx) {
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          const iz0 = w0 / az;
          const iz1 = w1 / bz;
          const iz2 = w2 / cz;
          const invZ = iz0 + iz1 + iz2;
          if (!(invZ > 1e-12)) continue;
          const pixelDepth = 1 / invZ;
          const pixelIndex = y * w + x;
          if (!(pixelDepth < depth[pixelIndex])) continue;
          const invTotal = 1 / invZ;
          const wa = iz0 * invTotal;
          const wb = iz1 * invTotal;
          const wc = iz2 * invTotal;
          const wx = w0x * wa + w1x * wb + w2x * wc;
          const wy = w0y * wa + w1y * wb + w2y * wc;
          const wz = w0z * wa + w1z * wb + w2z * wc;
          const nx = n0x * wa + n1x * wb + n2x * wc;
          const ny = n0y * wa + n1y * wb + n2y * wc;
          const nz = n0z * wa + n1z * wb + n2z * wc;
          let r = 1;
          let g = 1;
          let bl = 1;
          if (useMaterial) {
            evaluatePreparedInto(prepared, wx, wy, wz, nx, ny, nz, scratch);
            r = scratch[0];
            g = scratch[1];
            bl = scratch[2];
          } else if (hasColour) {
            r = c0[0] * wa + c1[0] * wb + c2[0] * wc;
            g = c0[1] * wa + c1[1] * wb + c2[1] * wc;
            bl = c0[2] * wa + c1[2] * wb + c2[2] * wc;
          }
          if (lighting?.enabled) {
            const linear = [
              srgbChannelToLinear(r),
              srgbChannelToLinear(g),
              srgbChannelToLinear(bl),
            ];
            const dir = [
              cameraEye[0] - wx,
              cameraEye[1] - wy,
              cameraEye[2] - wz,
            ];
            const shaded = shadeSurface({
              baseColor: linear,
              normal: [nx, ny, nz],
              worldPos: [wx, wy, wz],
              viewDir: dir,
              roughness: Number(material?.roughness ?? 0.6),
              metallic: Number(material?.metallic ?? 0),
              emission: material?.emission || [0, 0, 0],
              lighting,
            });
            r = linearChannelToSrgb(shaded[0]);
            g = linearChannelToSrgb(shaded[1]);
            bl = linearChannelToSrgb(shaded[2]);
          }
          depth[pixelIndex] = pixelDepth;
          const offset = pixelIndex * 4;
          data[offset] = r * 255;
          data[offset + 1] = g * 255;
          data[offset + 2] = bl * 255;
          data[offset + 3] = 255;
        }
      }
    }
  }
  return { width: w, height: h, data };
}
