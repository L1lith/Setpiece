// Coordinate conventions for the Lili integration.
//
// Lili's documented entity properties for 3D games are x/y/z and
// width/height/depth. Setpiece world units are carried directly in those
// properties. Lili's stock 2D utilities (virtual space, @x,y spawns,
// screen/world helpers) use a centre-origin, y-down space; conversions for
// those utilities live here and nowhere else, so the 3D world is never
// silently mapped into -50..+50.

export const WORLD_UP = 'y';

export function entityPosition(entity) {
  return [Number(entity?.x) || 0, Number(entity?.y) || 0, Number(entity?.z) || 0];
}

export function entitySize(entity) {
  return [
    Math.max(1, Number(entity?.width) || 1),
    Math.max(1, Number(entity?.height) || 1),
    Math.max(0, Number(entity?.depth) || 0),
  ];
}

/** Rotation in degrees, accepting an object, an array or Lili's 2D number. */
export function entityRotation(entity) {
  const rotation = entity?.rotation;
  if (Array.isArray(rotation)) {
    return [Number(rotation[0]) || 0, Number(rotation[1]) || 0, Number(rotation[2]) || 0];
  }
  if (typeof rotation === 'number') {
    // Lili's stock 2D renderers rotate in screen space; for Setpiece that is
    // the Z axis of a world where X is right and Y is up.
    return [0, 0, rotation];
  }
  return [
    Number(rotation?.x ?? entity?.rotationX) || 0,
    Number(rotation?.y ?? entity?.rotationY) || 0,
    Number(rotation?.z ?? entity?.rotationZ) || 0,
  ];
}

export function entityScale(entity) {
  const scale = entity?.scale;
  if (Array.isArray(scale)) {
    return [Number(scale[0]) || 1, Number(scale[1]) || 1, Number(scale[2]) || 1];
  }
  if (typeof scale === 'number') return [scale, scale, scale];
  return [
    Number(scale?.x ?? entity?.scaleX) || 1,
    Number(scale?.y ?? entity?.scaleY) || 1,
    Number(scale?.z ?? entity?.scaleZ) || 1,
  ];
}

export function writePosition(entity, position) {
  if (!entity) return;
  // Jabr stores warn on redundant writes; a grounded actor's y is unchanged
  // for most ticks, so only write the components that actually changed.
  if (entity.x !== position[0]) entity.x = position[0];
  if (entity.y !== position[1]) entity.y = position[1];
  if (entity.z !== position[2]) entity.z = position[2];
}

/**
 * A conversion helper for a project that mixes Lili's stock 2D coordinate
 * utilities. `virtualSize` is the stock space's size (typically 100), and
 * `unitsPerVirtual` maps one virtual unit into Setpiece world units. The
 * default is identity for the 3D world; only call this at the boundary of a
 * 2D utility.
 */
export function createVirtualSpace({ virtualSize = 100, unitsPerVirtual = 1 } = {}) {
  const center = virtualSize / 2;
  const scale = unitsPerVirtual;
  return {
    toWorld(virtualX, virtualY, height = 0) {
      return [(virtualX - center) * scale, height, (virtualY - center) * scale];
    },
    toVirtual(worldX, worldZ) {
      return [worldX / scale + center, worldZ / scale + center];
    },
    sizeToWorld(size) {
      return size * scale;
    },
    sizeToVirtual(size) {
      return size / scale;
    },
  };
}

/** Parse Lili's `level@x,y` spawn suffix. Missing numbers fall back to 0. */
export function parseSpawnSuffix(rawCoords) {
  if (typeof rawCoords !== 'string' || !rawCoords.includes(',')) return [0, 0];
  const values = rawCoords.split(',').map((value) => Number(value));
  return [Number.isFinite(values[0]) ? values[0] : 0, Number.isFinite(values[1]) ? values[1] : 0];
}
