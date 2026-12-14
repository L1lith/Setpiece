// CPU oracle for the procedural material mesh path.
//
// This is deliberately a small z-buffered triangle rasterizer: it must sample
// the same world-space material function as the WebGL2 shader so parity tests
// measure the shader rather than two different pattern definitions. It is not
// the general SVG rasterizer.
import * as M4 from '../mat4.js';
import { evaluateMaterial } from '../material.js';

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
  const modelView = M4.multiply(camera.view, world);
  const worldMatrix = world;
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
      vertices = clipTriangleNear(vertices, camera.near);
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
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const bary = screenBarycentric(a, b, c, x + 0.5, y + 0.5);
          if (!bary) continue;
          const [w0, w1, w2] = bary;
          const invZ = w0 / a.z + w1 / b.z + w2 / c.z;
          if (!(invZ > 1e-12)) continue;
          const pixelDepth = 1 / invZ;
          const pixelIndex = y * w + x;
          if (pixelDepth >= depth[pixelIndex]) continue;
          const perspective = [w0 / a.z, w1 / b.z, w2 / c.z];
          const total = perspective[0] + perspective[1] + perspective[2];
          const worldPoint = [0, 0, 0];
          const normal = [0, 0, 0];
          const vertexColour = [0, 0, 0];
          for (let corner = 0; corner < 3; corner++) {
            const weight = perspective[corner] / total;
            for (let axis = 0; axis < 3; axis++) {
              worldPoint[axis] += triangle[corner].world[axis] * weight;
              normal[axis] += triangle[corner].normal[axis] * weight;
              if (triangle[corner].colour) {
                vertexColour[axis] += triangle[corner].colour[axis] * weight;
              }
            }
          }
          const colour = material
            ? evaluateMaterial(material, worldPoint, normal)
            : (mesh.colors ? vertexColour : [1, 1, 1]);
          depth[pixelIndex] = pixelDepth;
          const offset = pixelIndex * 4;
          data[offset] = colour[0] * 255;
          data[offset + 1] = colour[1] * 255;
          data[offset + 2] = colour[2] * 255;
          data[offset + 3] = 255;
        }
      }
    }
  }
  return { width: w, height: h, data };
}
