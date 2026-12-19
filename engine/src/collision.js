// Deterministic 3D collision and character controller.
//
// Fixed-step, seeded and free of wall-clock reads. The same world is used by
// editor Play, the runtime and the Lili physics plugin, so a level behaves the
// same in all three. Shapes are box, capsule, plane and voxel-grid; the
// character controller resolves one world axis at a time so a floor/wall/box
// test cannot tunnel through a corner, and events are queued then flushed
// after the step to avoid mutating during iteration.

import { voxelCellShapeBoxes } from './voxel.js';

const EPSILON = 1e-6;

function aabbOverlap(a, b) {
  return a.min[0] < b.max[0] - EPSILON && a.max[0] > b.min[0] + EPSILON
    && a.min[1] < b.max[1] - EPSILON && a.max[1] > b.min[1] + EPSILON
    && a.min[2] < b.max[2] - EPSILON && a.max[2] > b.min[2] + EPSILON;
}

function aabbFromCenter(center, size) {
  const hx = Math.max(0, size[0]) / 2;
  const hy = Math.max(0, size[1]) / 2;
  const hz = Math.max(0, size[2]) / 2;
  return {
    min: [center[0] - hx, center[1] - hy, center[2] - hz],
    max: [center[0] + hx, center[1] + hy, center[2] + hz],
  };
}

export function entityBody(entity) {
  // The slice's character is a vertical capsule, but resolution against boxes is
  // axis-aligned at its widest point. That keeps the controller stable on steps
  // and corners without a full swept-capsule solver.
  const width = Math.max(1, Number(entity.width) || 1);
  const depth = Math.max(1, Number(entity.depth) || width);
  const height = Math.max(1, Number(entity.height) || 1);
  const radius = entity.collider?.radius ?? Math.max(width, depth) * 0.42;
  const bodyHeight = entity.collider?.height ?? height;
  return {
    shape: 'capsule',
    radius,
    height: bodyHeight,
    center: [entity.x, entity.y, entity.z],
    half: [radius, bodyHeight / 2, radius],
  };
}

export function colliderAabb(collider) {
  if (!collider) return null;
  if (collider.shape === 'plane') {
    return {
      min: [-Infinity, -Infinity, -Infinity],
      max: [Infinity, Infinity, Infinity],
    };
  }
  const size = collider.shape === 'capsule'
    ? [collider.radius * 2, collider.height, collider.radius * 2]
    : collider.size;
  return aabbFromCenter(collider.position, size);
}

export function triggerAabb(trigger) {
  return colliderAabb(trigger);
}

/** Closest point on a world AABB to a point. */
function closestOnAabb(box, point) {
  return [
    Math.max(box.min[0], Math.min(box.max[0], point[0])),
    Math.max(box.min[1], Math.min(box.max[1], point[1])),
    Math.max(box.min[2], Math.min(box.max[2], point[2])),
  ];
}

/** Distance from a vertical capsule's segment to a point. */
function capsuleSegmentDistance(entity, point) {
  const body = entityBody(entity);
  const half = body.height / 2 - body.radius;
  const clampedY = Math.max(entity.y - Math.max(0, half), Math.min(entity.y + Math.max(0, half), point[1]));
  return Math.hypot(point[0] - entity.x, point[1] - clampedY, point[2] - entity.z);
}

export function entityIntersectsBox(entity, box, shape = 'capsule') {
  if (!box) return false;
  if (shape === 'capsule') {
    const point = closestOnAabb(box, [entity.x, entity.y, entity.z]);
    return capsuleSegmentDistance(entity, point) <= entityBody(entity).radius + EPSILON;
  }
  const body = entityBody(entity);
  return aabbOverlap(
    aabbFromCenter([entity.x, entity.y, entity.z], [body.radius * 2, body.height, body.radius * 2]),
    box,
  );
}

/** Point query for trigger volumes. */
export function pointInTrigger(trigger, point) {
  if (trigger.shape === 'capsule') {
    const radius = Math.max(1e-6, trigger.radius || 1);
    const half = Math.max(0, (trigger.height || 2) / 2 - radius);
    const y = Math.max(trigger.position[1] - half, Math.min(trigger.position[1] + half, point[1]));
    return Math.hypot(point[0] - trigger.position[0], point[1] - y, point[2] - trigger.position[2]) <= radius;
  }
  if (trigger.shape === 'plane') {
    const normal = trigger.normal || [0, 1, 0];
    return (point[0] - trigger.position[0]) * normal[0]
      + (point[1] - trigger.position[1]) * normal[1]
      + (point[2] - trigger.position[2]) * normal[2] <= 0;
  }
  const box = colliderAabb(trigger);
  return point[0] >= box.min[0] && point[0] <= box.max[0]
    && point[1] >= box.min[1] && point[1] <= box.max[1]
    && point[2] >= box.min[2] && point[2] <= box.max[2];
}

function voxelCellsInAabb(volume, collider, aabb) {
  const cell = Math.max(1e-6, Number(volume.cellSize) || Number(collider.cellSize) || 1);
  const origin = [
    collider.position[0] - (volume.dimensions[0] * cell) / 2,
    collider.position[1] - (volume.dimensions[1] * cell) / 2,
    collider.position[2] - (volume.dimensions[2] * cell) / 2,
  ];
  const min = [
    Math.floor((aabb.min[0] - origin[0]) / cell),
    Math.floor((aabb.min[1] - origin[1]) / cell),
    Math.floor((aabb.min[2] - origin[2]) / cell),
  ];
  const max = [
    Math.ceil((aabb.max[0] - origin[0]) / cell),
    Math.ceil((aabb.max[1] - origin[1]) / cell),
    Math.ceil((aabb.max[2] - origin[2]) / cell),
  ];
  const occupied = new Map((volume.cells || []).map((entry) => [`${entry.x},${entry.y},${entry.z}`, entry]));
  const cells = [];
  for (let z = Math.max(0, min[2]); z < Math.min(volume.dimensions[2], max[2]); z++) {
    for (let y = Math.max(0, min[1]); y < Math.min(volume.dimensions[1], max[1]); y++) {
      for (let x = Math.max(0, min[0]); x < Math.min(volume.dimensions[0], max[0]); x++) {
        const entry = occupied.get(`${x},${y},${z}`);
        if (!entry) continue;
        for (const box of voxelCellShapeBoxes(entry)) {
          cells.push({
            min: [
              origin[0] + (x + box[0]) * cell,
              origin[1] + (y + box[1]) * cell,
              origin[2] + (z + box[2]) * cell,
            ],
            max: [
              origin[0] + (x + box[3]) * cell,
              origin[1] + (y + box[4]) * cell,
              origin[2] + (z + box[5]) * cell,
            ],
          });
        }
      }
    }
  }
  return cells;
}

function boxForCollider(collider, voxels) {
  if (collider.shape === 'voxel-grid') {
    const volume = voxels?.get(collider.voxelObjectId);
    if (!volume) return null;
    const cell = Math.max(1e-6, Number(volume.cellSize) || 1);
    return aabbFromCenter(collider.position, [
      volume.dimensions[0] * cell,
      volume.dimensions[1] * cell,
      volume.dimensions[2] * cell,
    ]);
  }
  return colliderAabb(collider);
}

function pushOutAxis(entity, box, axis, direction, half) {
  // `half` is already half the body extent; aabbFromCenter expects a full size.
  const bodyMin = [entity.x - half[0], entity.y - half[1], entity.z - half[2]];
  const bodyMax = [entity.x + half[0], entity.y + half[1], entity.z + half[2]];
  if (!aabbOverlap({ min: bodyMin, max: bodyMax }, box)) return false;
  if (axis === 0) {
    if (direction > 0) entity.x -= bodyMax[0] - box.min[0];
    else entity.x += box.max[0] - bodyMin[0];
    entity.velocity.x = 0;
  } else if (axis === 2) {
    if (direction > 0) entity.z -= bodyMax[2] - box.min[2];
    else entity.z += box.max[2] - bodyMin[2];
    entity.velocity.z = 0;
  } else {
    if (direction > 0) {
      entity.y -= bodyMax[1] - box.min[1];
      entity.velocity.y = 0;
    } else {
      entity.y += box.max[1] - bodyMin[1];
      entity.velocity.y = 0;
      entity.grounded = true;
    }
  }
  return true;
}

/**
 * @param {object} options
 *   colliders: normalized collider records (static world)
 *   triggers: normalized trigger records
 *   voxels: map objectId -> normalized voxel volume
 *   gravity: [x, y, z]
 *   groundY: implicit floor height, or null to disable
 */
export function createPhysicsWorld(options = {}) {
  const gravity = Array.isArray(options.gravity) ? options.gravity.slice(0, 3) : [0, -9.81, 0];
  const groundY = options.groundY === null ? null : Number(options.groundY ?? 0);
  const colliders = (options.colliders || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const triggers = (options.triggers || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const voxels = options.voxels || new Map();
  const activeTriggers = new Set();
  const collisionPairs = new Set();
  const events = [];
  let time = 0;
  let currentLevel = options.level || null;
  const levelMatch = (entry) => !currentLevel || !entry.level || entry.level === currentLevel;

  const worldBoxes = () => colliders
    .filter(levelMatch)
    .map((collider) => ({ collider, box: boxForCollider(collider, voxels) }))
    .filter((entry) => entry.box);

  const step = (entities, input, dt) => {
    events.length = 0;
    time += dt;
    const moving = entities
      .filter((entity) => entity.controller === 'character' && entity.visible !== false)
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const staticBoxes = worldBoxes();
    for (const entity of moving) {
      const body = entityBody(entity);
      const half = [body.radius, body.height / 2, body.radius];
      const speed = Number(entity.speed) || 120;
      const gravityScale = Number(entity.gravityScale ?? 1);
      const wasGrounded = entity.grounded === true;
      const inputX = entity.inputMove?.x ?? 0;
      const inputZ = entity.inputMove?.z ?? 0;
      entity.velocity.x = inputX * speed;
      entity.velocity.z = inputZ * speed;
      if (Math.hypot(inputX, inputZ) > 1e-6) {
        // Entity front is local -Z (matching face-camera); yaw that faces the
        // movement direction is atan2(-x, -z). Attachments follow this gameplay
        // heading, never the render-time billboard transform.
        const yaw = (Math.atan2(-inputX, -inputZ) * 180) / Math.PI;
        if (Array.isArray(entity.rotation)) entity.rotation[1] = yaw;
        else if (entity.rotation && typeof entity.rotation === 'object') entity.rotation = { ...entity.rotation, y: yaw };
        else entity.rotation = { x: 0, y: yaw, z: 0 };
      }
      entity.velocity.y += gravity[1] * gravityScale * dt;
      if (entity.inputMove?.jump && wasGrounded) entity.velocity.y = Number(entity.jumpSpeed) || 220;
      entity.grounded = false;

      const moveAxis = (axis, amount) => {
        if (!amount) return;
        const key = axis === 0 ? 'x' : axis === 1 ? 'y' : 'z';
        entity[key] += amount;
        // The implicit floor keeps simple scenes playable before a collider is
        // authored, and matches the pre-collision slice's y = halfHeight floor.
        if (axis === 1 && groundY != null && entity.y - half[1] < groundY) {
          entity.y = groundY + half[1];
          entity.velocity.y = 0;
          entity.grounded = true;
        }
        for (const { collider, box } of staticBoxes) {
          if (collider.shape === 'plane') {
            const normal = collider.normal || [0, 1, 0];
            // A plane is a solid half-space behind its normal. Only a downward
            // normal is treated as a floor for the slice; walls use boxes.
            if (normal[1] > 0.5 && entity.y - half[1] < collider.position[1]) {
              entity.y = collider.position[1] + half[1];
              entity.velocity.y = 0;
              entity.grounded = true;
            }
            continue;
          }
          if (collider.shape === 'voxel-grid') {
            const volume = voxels.get(collider.voxelObjectId);
            if (!volume) continue;
            const cells = voxelCellsInAabb(volume, collider, aabbFromCenter(
              [entity.x, entity.y, entity.z],
              [half[0] * 2, half[1] * 2, half[2] * 2],
            ));
            for (const cell of cells) pushOutAxis(entity, cell, axis, amount, half);
            continue;
          }
          pushOutAxis(entity, box, axis, amount, half);
        }
      };

      // Axis-separated movement. Horizontal blocking is retried once with a
      // step lift, which is enough for a kerb or a low box edge.
      const startX = entity.x;
      const startZ = entity.z;
      const dx = entity.velocity.x * dt;
      const dz = entity.velocity.z * dt;
      moveAxis(0, dx);
      if (entity.x === startX && wasGrounded && Math.abs(dx) > 1e-6) {
        const savedY = entity.y;
        entity.x = startX;
        entity.y += Number(entity.stepHeight ?? 8);
        moveAxis(0, dx);
        if (entity.x === startX) entity.y = savedY;
      }
      moveAxis(2, dz);
      if (entity.z === startZ && wasGrounded && Math.abs(dz) > 1e-6) {
        const savedY = entity.y;
        entity.z = startZ;
        entity.y += Number(entity.stepHeight ?? 8);
        moveAxis(2, dz);
        if (entity.z === startZ) entity.y = savedY;
      }
      moveAxis(1, entity.velocity.y * dt);
      if (entity.y - half[1] <= (groundY ?? -Infinity) + EPSILON) {
        entity.y = groundY + half[1];
        entity.velocity.y = 0;
        entity.grounded = true;
      }

      // Collision start/end bookkeeping for the physics plugin and gameplay.
      for (const { collider, box } of staticBoxes) {
        const pair = `${entity.id}|${collider.id}`;
        const hit = collider.shape === 'plane'
          ? entity.y - half[1] <= collider.position[1] + EPSILON
          : entityIntersectsBox(entity, box);
        if (hit && !collisionPairs.has(pair)) {
          collisionPairs.add(pair);
          events.push({ type: 'collisionstart', entityId: entity.id, colliderId: collider.id, tag: collider.tag });
        } else if (!hit && collisionPairs.has(pair)) {
          collisionPairs.delete(pair);
          events.push({ type: 'collisionend', entityId: entity.id, colliderId: collider.id, tag: collider.tag });
        }
      }

      for (const trigger of triggers.filter(levelMatch)) {
        if (trigger._consumed) continue;
        const key = `${entity.id}|${trigger.id}`;
        let inside;
        if (trigger.shape === 'plane') inside = pointInTrigger(trigger, [entity.x, entity.y - half[1], entity.z]);
        else inside = entityIntersectsBox(entity, triggerAabb(trigger));
        if (inside && !activeTriggers.has(key)) {
          activeTriggers.add(key);
          events.push({ type: 'triggerenter', entityId: entity.id, triggerId: trigger.id, trigger });
          if (trigger.once) trigger._consumed = true;
        } else if (!inside && activeTriggers.has(key)) {
          activeTriggers.delete(key);
          events.push({ type: 'triggerexit', entityId: entity.id, triggerId: trigger.id, trigger });
        }
      }
    }
    return events;
  };

  return {
    colliders,
    triggers,
    gravity,
    groundY,
    step,
    setLevel(level) {
      currentLevel = level || null;
      activeTriggers.clear();
      collisionPairs.clear();
    },
    get time() { return time; },
    events,
    snapshot() {
      return {
        time,
        activeTriggers: [...activeTriggers].sort(),
        collisionPairs: [...collisionPairs].sort(),
        consumed: triggers.filter((trigger) => trigger._consumed).map((trigger) => trigger.id),
      };
    },
  };
}
