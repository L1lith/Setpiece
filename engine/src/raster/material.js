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
import { voxelBlockLightRgb, voxelEmissionRgb } from '../voxel-light.js';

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
        local: a.local ? a.local.map((value, axis) => value + (b.local[axis] - value) * t) : null,
        localNormal: a.localNormal ? a.localNormal.slice() : null,
        uv: a.uv ? a.uv.map((value, axis) => value + (b.uv[axis] - value) * t) : null,
        tile: a.tile,
        flags: a.flags,
        edgeMask: a.edgeMask,
        blockLight: a.blockLight
          ? a.blockLight.map((value, axis) => value + (b.blockLight[axis] - value) * t)
          : null,
        blockEmission: a.blockEmission
          ? a.blockEmission.map((value, axis) => value + (b.blockEmission[axis] - value) * t)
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

function createTarget(width, height, background) {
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
  return { width: w, height: h, data, depth };
}

export function renderMaterialMeshGroups(groups, options = {}) {
  const target = createTarget(options.width, options.height, options.background || null);
  const order = { opaque: 0, cutout: 1, translucent: 2 };
  const view = options.camera?.view
    ? M4.multiply(options.camera.view, options.world || M4.identity())
    : null;
  const depthOf = (group) => {
    const centroid = group?.mesh?.centroid;
    if (!view || !centroid) return 0;
    return M4.transformPoint(view, centroid[0], centroid[1], centroid[2])[2];
  };
  const sorted = [...(groups || [])].sort((a, b) => {
    const typeDiff = (order[a.renderType || 'opaque'] ?? 0) - (order[b.renderType || 'opaque'] ?? 0);
    if (typeDiff) return typeDiff;
    if ((a.renderType || 'opaque') === 'translucent') return depthOf(b) - depthOf(a);
    return 0;
  });
  for (const group of sorted) {
    if (!group?.mesh) continue;
    renderMaterialMeshInto(group.mesh, {
      ...options,
      background: null,
      voxelRenderType: group.renderType || 'opaque',
      opacity: Number(options.opacity ?? 1),
    }, target);
  }
  return { width: target.width, height: target.height, data: target.data };
}

export function renderMaterialMesh(mesh, options = {}) {
  const target = createTarget(options.width, options.height, options.background || null);
  return renderMaterialMeshInto(mesh, options, target);
}

function renderMaterialMeshInto(mesh, {
  material,
  world = M4.identity(),
  camera,
  width,
  height,
  background = null,
  lighting = null,
  voxelOutline = null,
  voxelTextures = null,
  voxelRenderType = 'opaque',
  opacity = 1,
} = {}, target = null) {
  const w = Math.max(1, Math.round(target?.width ?? width));
  const h = Math.max(1, Math.round(target?.height ?? height));
  let data;
  let depth;
  if (target) {
    data = target.data;
    depth = target.depth;
  } else {
    const created = createTarget(w, h, background);
    data = created.data;
    depth = created.depth;
  }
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
  const outline = voxelOutline && mesh.uvs && mesh.edgeMasks
    && (voxelOutline.mode === 'blocks' || voxelOutline.mode === 'edges' || voxelOutline.mode === 'regions')
    ? voxelOutline
    : null;
  const outlineMode = outline ? (outline.mode === 'blocks' ? 1 : (outline.mode === 'edges' ? 2 : 3)) : 0;
  const outlineWidth = Math.max(0.1, Number(outline?.width) || 1.3);
  const outlineCell = Math.max(1e-4, Number(outline?.cellSize) || 1);
  const outlineHalf = Array.isArray(outline?.halfExtent) && outline.halfExtent.length === 3
    ? outline.halfExtent
    : [0, 0, 0];
  const textureLayers = voxelTextures?.layers || (Array.isArray(voxelTextures) ? voxelTextures : null);
  // Voxel meshes already carry their own flood-filled block light; do not add
  // the same voxel emitters again as point lights on those surfaces.
  const surfaceLighting = lighting?.enabled && mesh.flags && lighting.lights?.some((light) => light.source === 'voxel')
    ? { ...lighting, lights: lighting.lights.filter((light) => light.source !== 'voxel') }
    : lighting;
  const transformed = [];
  for (let index = 0; index < vertexCount; index++) {
    const local = [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
    const localNormal = [normals[index * 3], normals[index * 3 + 1], normals[index * 3 + 2]];
    const worldPoint = M4.transformPoint(worldMatrix, local[0], local[1], local[2]);
    const view = M4.transformPoint(modelView, local[0], local[1], local[2]);
    const normal = M4.transformPoint(
      [worldMatrix[0], worldMatrix[1], worldMatrix[2], 0,
        worldMatrix[4], worldMatrix[5], worldMatrix[6], 0,
        worldMatrix[8], worldMatrix[9], worldMatrix[10], 0,
        0, 0, 0, 1],
      localNormal[0], localNormal[1], localNormal[2],
    );
    const vertexColour = mesh.colors
      ? [mesh.colors[index * 4], mesh.colors[index * 4 + 1], mesh.colors[index * 4 + 2]]
      : null;
    transformed.push({
      world: worldPoint,
      normal,
      view,
      colour: vertexColour,
      local,
      localNormal,
      uv: mesh.uvs ? [mesh.uvs[index * 2], mesh.uvs[index * 2 + 1]] : [0, 0],
      tile: mesh.tileIndices ? mesh.tileIndices[index] : -1,
      flags: mesh.flags ? mesh.flags[index] : 0,
      edgeMask: mesh.edgeMasks ? mesh.edgeMasks[index] : 0,
      blockLight: mesh.flags ? voxelBlockLightRgb(mesh.flags[index]) : null,
      blockEmission: mesh.flags ? voxelEmissionRgb(mesh.flags[index]) : null,
    });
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
      const dw0dy = (cx - bx) * invDen;
      const dw1dy = (ax - cx) * invDen;
      const dw2dx = -(dw0dx + dw1dx);
      const dw2dy = -(dw0dy + dw1dy);
      const v0 = triangle[0], v1 = triangle[1], v2 = triangle[2];
      const outlineMask = outline ? (v0.edgeMask || 0) : 0;
      const outlineGrad = outline && outlineMask ? [
        Math.max(1e-5, Math.abs(dw0dx) + Math.abs(dw0dy)),
        Math.max(1e-5, Math.abs(dw1dx) + Math.abs(dw1dy)),
        Math.max(1e-5, Math.abs(dw2dx) + Math.abs(dw2dy)),
      ] : null;
      let outlineGridAxes = null;
      if (outline && (
        (outlineMode === 1 && (outlineMask & 64))
        || (outlineMode === 2 && (outlineMask & 2048))
        || (outlineMode === 3 && (outlineMask & 524288))
      )) {
        const an = v0.localNormal.map((value) => Math.abs(value));
        if (an[0] >= an[1] && an[0] >= an[2]) outlineGridAxes = [1, 2];
        else if (an[1] >= an[0] && an[1] >= an[2]) outlineGridAxes = [0, 2];
        else outlineGridAxes = [0, 1];
      }
      const outlineQ = outline && outlineGridAxes ? {
        q0x: dw0dx / az, q1x: dw1dx / bz, q2x: dw2dx / cz,
        q0y: dw0dy / az, q1y: dw1dy / bz, q2y: dw2dy / cz,
      } : null;
      const tileIndex = v0.tile != null && Number.isFinite(v0.tile) ? Math.floor(v0.tile) : -1;
      const texLayer = textureLayers && tileIndex >= 0 && tileIndex < textureLayers.length
        ? textureLayers[tileIndex]
        : null;
      const textureTint = Boolean(v0.flags & 4);
      const uv0 = v0.uv, uv1 = v1.uv, uv2 = v2.uv;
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
          let sourceAlpha = 1;
          let outlineStrength = 0;
          let outlineR = 0;
          let outlineG = 0;
          let outlineB = 0;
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
          if (outline && outlineMask) {
            let edgeDist = 1e9;
            let cellU = 0;
            let cellV = 0;
            let cellGu = 1;
            let cellGv = 1;
            if (outlineGridAxes && outlineQ) {
              const l0 = v0.local, l1 = v1.local, l2 = v2.local;
              const lx = (l0[0] * iz0 + l1[0] * iz1 + l2[0] * iz2) * invTotal;
              const ly = (l0[1] * iz0 + l1[1] * iz1 + l2[1] * iz2) * invTotal;
              const lz = (l0[2] * iz0 + l1[2] * iz1 + l2[2] * iz2) * invTotal;
              const dInvZdx = outlineQ.q0x + outlineQ.q1x + outlineQ.q2x;
              const dInvZdy = outlineQ.q0y + outlineQ.q1y + outlineQ.q2y;
              const localAt = [lx, ly, lz];
              const dLocDx = [
                ((l0[0] * outlineQ.q0x + l1[0] * outlineQ.q1x + l2[0] * outlineQ.q2x) - lx * dInvZdx) * invTotal,
                ((l0[1] * outlineQ.q0x + l1[1] * outlineQ.q1x + l2[1] * outlineQ.q2x) - ly * dInvZdx) * invTotal,
                ((l0[2] * outlineQ.q0x + l1[2] * outlineQ.q1x + l2[2] * outlineQ.q2x) - lz * dInvZdx) * invTotal,
              ];
              const dLocDy = [
                ((l0[0] * outlineQ.q0y + l1[0] * outlineQ.q1y + l2[0] * outlineQ.q2y) - lx * dInvZdy) * invTotal,
                ((l0[1] * outlineQ.q0y + l1[1] * outlineQ.q1y + l2[1] * outlineQ.q2y) - ly * dInvZdy) * invTotal,
                ((l0[2] * outlineQ.q0y + l1[2] * outlineQ.q1y + l2[2] * outlineQ.q2y) - lz * dInvZdy) * invTotal,
              ];
              const axisU = outlineGridAxes[0];
              const axisV = outlineGridAxes[1];
              cellU = (localAt[axisU] + outlineHalf[axisU]) / outlineCell;
              cellV = (localAt[axisV] + outlineHalf[axisV]) / outlineCell;
              cellGu = Math.max(1e-5,
                Math.abs(dLocDx[axisU]) / outlineCell + Math.abs(dLocDy[axisU]) / outlineCell);
              cellGv = Math.max(1e-5,
                Math.abs(dLocDx[axisV]) / outlineCell + Math.abs(dLocDy[axisV]) / outlineCell);
            }
            if (outlineMode === 1) {
              if (outlineGridAxes) {
                const du = Math.abs(cellU - Math.round(cellU)) / cellGu;
                const dv = Math.abs(cellV - Math.round(cellV)) / cellGv;
                edgeDist = Math.min(du, dv) * 2;
              } else {
                if (outlineMask & 1) edgeDist = Math.min(edgeDist, w0 / outlineGrad[0]);
                if (outlineMask & 2) edgeDist = Math.min(edgeDist, w1 / outlineGrad[1]);
                if (outlineMask & 4) edgeDist = Math.min(edgeDist, w2 / outlineGrad[2]);
              }
            } else if (outlineMode === 2 && outlineGridAxes) {
              const fu = cellU - Math.floor(cellU);
              const fv = cellV - Math.floor(cellV);
              if (outlineMask & 128) edgeDist = Math.min(edgeDist, fu / cellGu);
              if (outlineMask & 256) edgeDist = Math.min(edgeDist, (1 - fu) / cellGu);
              if (outlineMask & 512) edgeDist = Math.min(edgeDist, fv / cellGv);
              if (outlineMask & 1024) edgeDist = Math.min(edgeDist, (1 - fv) / cellGv);
            } else if (outlineMode === 2) {
              if (outlineMask & 8) edgeDist = Math.min(edgeDist, w0 / outlineGrad[0]);
              if (outlineMask & 16) edgeDist = Math.min(edgeDist, w1 / outlineGrad[1]);
              if (outlineMask & 32) edgeDist = Math.min(edgeDist, w2 / outlineGrad[2]);
            } else if (outlineGridAxes) {
              const fu = cellU - Math.floor(cellU);
              const fv = cellV - Math.floor(cellV);
              if (outlineMask & 32768) edgeDist = Math.min(edgeDist, fu / cellGu);
              if (outlineMask & 65536) edgeDist = Math.min(edgeDist, (1 - fu) / cellGu);
              if (outlineMask & 131072) edgeDist = Math.min(edgeDist, fv / cellGv);
              if (outlineMask & 262144) edgeDist = Math.min(edgeDist, (1 - fv) / cellGv);
            } else {
              if (outlineMask & 4096) edgeDist = Math.min(edgeDist, w0 / outlineGrad[0]);
              if (outlineMask & 8192) edgeDist = Math.min(edgeDist, w1 / outlineGrad[1]);
              if (outlineMask & 16384) edgeDist = Math.min(edgeDist, w2 / outlineGrad[2]);
            }
            const strength = Math.max(0, Math.min(1, outlineWidth + 0.5 - edgeDist));
            if (strength > 0) outlineStrength = strength;
          }
          if (texLayer && uv0 && uv1 && uv2) {
            const u = uv0[0] * wa + uv1[0] * wb + uv2[0] * wc;
            const v = uv0[1] * wa + uv1[1] * wb + uv2[1] * wc;
            const fu = u - Math.floor(u);
            const fv = v - Math.floor(v);
            const size = texLayer.size;
            const px = Math.min(size - 1, Math.max(0, Math.floor(fu * size)));
            const py = Math.min(size - 1, Math.max(0, Math.floor(fv * size)));
            const toffset = (py * size + px) * 4;
            const tex = texLayer.data;
            const texAlpha = tex[toffset + 3];
            const alphaCutoff = voxelRenderType === 'cutout' ? 128 : 5;
            if (texAlpha < alphaCutoff) continue;
            sourceAlpha = texAlpha / 255;
            r = tex[toffset] / 255;
            g = tex[toffset + 1] / 255;
            bl = tex[toffset + 2] / 255;
            if (textureTint && hasColour) {
              r *= c0[0] * wa + c1[0] * wb + c2[0] * wc;
              g *= c0[1] * wa + c1[1] * wb + c2[1] * wc;
              bl *= c0[2] * wa + c1[2] * wb + c2[2] * wc;
            }
          }
          if (outlineStrength > 0) {
            // Match the WebGL2 shader: the contrast choice uses the final
            // (texture-sampled, tinted) colour. CPU previously looked at the
            // vertex colour before sampling, so dark textures such as glazed
            // terracotta appeared white-outlined only on the GPU.
            const lum = 0.299 * r + 0.587 * g + 0.114 * bl;
            const dark = lum > 0.16;
            const outlineR = dark ? 0.025 : 0.96;
            const outlineG = dark ? 0.03 : 0.97;
            const outlineB = dark ? 0.035 : 0.98;
            r += (outlineR - r) * outlineStrength;
            g += (outlineG - g) * outlineStrength;
            bl += (outlineB - bl) * outlineStrength;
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
            const baseBlock = v0.blockLight || [0, 0, 0];
            const baseEmission = v0.blockEmission || [0, 0, 0];
            const v1Block = v1.blockLight || baseBlock;
            const v2Block = v2.blockLight || baseBlock;
            const v1Emission = v1.blockEmission || baseEmission;
            const v2Emission = v2.blockEmission || baseEmission;
            const blockRgb = [
              baseBlock[0] * wa + v1Block[0] * wb + v2Block[0] * wc,
              baseBlock[1] * wa + v1Block[1] * wb + v2Block[1] * wc,
              baseBlock[2] * wa + v1Block[2] * wb + v2Block[2] * wc,
            ];
            const blockEmit = [
              baseEmission[0] * wa + v1Emission[0] * wb + v2Emission[0] * wc,
              baseEmission[1] * wa + v1Emission[1] * wb + v2Emission[1] * wc,
              baseEmission[2] * wa + v1Emission[2] * wb + v2Emission[2] * wc,
            ];
            const materialEmission = material?.emission || [0, 0, 0];
            const shaded = shadeSurface({
              baseColor: linear,
              normal: [nx, ny, nz],
              worldPos: [wx, wy, wz],
              viewDir: dir,
              roughness: Number(material?.roughness ?? 0.6),
              metallic: Number(material?.metallic ?? 0),
              emission: [
                (materialEmission[0] || 0) + blockEmit[0],
                (materialEmission[1] || 0) + blockEmit[1],
                (materialEmission[2] || 0) + blockEmit[2],
              ],
              lighting: surfaceLighting,
            });
            r = linearChannelToSrgb(shaded[0] + linear[0] * blockRgb[0]);
            g = linearChannelToSrgb(shaded[1] + linear[1] * blockRgb[1]);
            bl = linearChannelToSrgb(shaded[2] + linear[2] * blockRgb[2]);
          }
          const offset = pixelIndex * 4;
          if (voxelRenderType === 'translucent') {
            const sa = sourceAlpha * Math.max(0, Math.min(1, Number(opacity) || 1));
            if (sa <= 0) continue;
            const da = data[offset + 3] / 255;
            const oa = sa + da * (1 - sa);
            if (oa > 0) {
              const dr = data[offset] / 255;
              const dg = data[offset + 1] / 255;
              const db = data[offset + 2] / 255;
              data[offset] = ((r * sa + dr * da * (1 - sa)) / oa) * 255;
              data[offset + 1] = ((g * sa + dg * da * (1 - sa)) / oa) * 255;
              data[offset + 2] = ((bl * sa + db * da * (1 - sa)) / oa) * 255;
              data[offset + 3] = oa * 255;
            }
            // Translucent groups depth-test against opaque geometry but do not
            // write depth, so layered faces inside the same block type blend.
          } else {
            depth[pixelIndex] = pixelDepth;
            data[offset] = r * 255;
            data[offset + 1] = g * 255;
            data[offset + 2] = bl * 255;
            data[offset + 3] = 255;
          }
        }
      }
    }
  }
  return { width: w, height: h, data };
}
