// Shared deterministic input action and movement-frame resolver.
//
// Device adapters (keyboard listeners and the Lux-Pad browser adapter) produce
// a plain held-action snapshot. The simulation consumes only that snapshot, so
// editor Play, the exported Lili game, replay and offline video cannot drift.
// Movement is resolved in a named frame: world axes, the gameplay camera's
// ground basis, or the character's facing. A locked camera changes its yaw only
// on an explicit action, so its camera-relative basis is stable while held.
//
// Zero-dependency plain ESM.

export const INPUT_MOVEMENT_FRAMES = ['world', 'camera', 'character'];

const DEFAULT_MOVE_KEYS = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
};

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function stringList(value) {
  if (Array.isArray(value)) return value.map((entry) => String(entry)).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function normalizeKeyList(value) {
  return stringList(value).map((entry) => entry === ' ' ? 'Space' : entry);
}

function normalizeVector2Action(entry) {
  const keys = entry?.keys && typeof entry.keys === 'object' ? entry.keys : {};
  const controller = typeof entry?.controller === 'string' && entry.controller
    ? entry.controller
    : (Array.isArray(entry?.controller) ? String(entry.controller[0] || 'leftStick') : 'leftStick');
  return {
    type: 'vector2',
    keys: {
      up: normalizeKeyList(keys.up ?? entry?.keyboard?.up ?? DEFAULT_MOVE_KEYS.up),
      down: normalizeKeyList(keys.down ?? entry?.keyboard?.down ?? DEFAULT_MOVE_KEYS.down),
      left: normalizeKeyList(keys.left ?? entry?.keyboard?.left ?? DEFAULT_MOVE_KEYS.left),
      right: normalizeKeyList(keys.right ?? entry?.keyboard?.right ?? DEFAULT_MOVE_KEYS.right),
    },
    controller: controller === 'dPad' ? 'dPad' : 'leftStick',
  };
}

function normalizeButtonAction(entry, fallbackKeys = [], fallbackController = []) {
  return {
    type: 'button',
    keys: normalizeKeyList(entry?.keys ?? entry?.keyboard ?? fallbackKeys),
    controller: stringList(entry?.controller ?? fallbackController),
  };
}

export function defaultInputSection() {
  return {
    movementFrame: 'world',
    actions: {
      move: normalizeVector2Action({}),
      jump: normalizeButtonAction({ keys: ['Space'], controller: ['a'] }),
      rotateCamera: normalizeButtonAction({ keys: ['KeyE'], controller: ['rb'] }),
    },
  };
}

/** Normalize an authored `input` section while keeping unknown actions. */
export function normalizeInputSection(source) {
  const input = source && typeof source === 'object' ? source : {};
  const defaults = defaultInputSection();
  const actions = {};
  const rawActions = input.actions && typeof input.actions === 'object' ? input.actions : {};
  for (const [name, entry] of Object.entries(rawActions)) {
    if (!name || !entry || typeof entry !== 'object') continue;
    actions[name] = entry.type === 'vector2' || name === 'move'
      ? normalizeVector2Action(entry)
      : normalizeButtonAction(entry);
  }
  // Built-in gameplay consumers use these names; keep defaults for any action
  // a scene has not overridden so older documents remain playable.
  if (!actions.move) actions.move = defaults.actions.move;
  if (!actions.jump) actions.jump = defaults.actions.jump;
  if (!actions.rotateCamera) actions.rotateCamera = defaults.actions.rotateCamera;
  const frame = INPUT_MOVEMENT_FRAMES.includes(input.movementFrame)
    ? input.movementFrame
    : (input.movementFrame === 'cameraDirection' ? 'camera' : 'world');
  return {
    movementFrame: frame,
    actions,
  };
}

export function defaultCameraTurnConfig() {
  return {
    enabled: false,
    action: 'rotateCamera',
    stepDegrees: 90,
    mode: 'toggle',
    transition: 0.15,
  };
}

export function normalizeCameraTurnConfig(source) {
  const base = defaultCameraTurnConfig();
  if (!source || typeof source !== 'object') return base;
  const mode = ['toggle', 'cycleRight', 'cycleLeft'].includes(source.mode) ? source.mode : 'toggle';
  const rawTransition = source.transition ?? source.transitionSeconds;
  const transition = rawTransition == null ? base.transition : Number(rawTransition);
  return {
    enabled: source.enabled != null ? source.enabled !== false : true,
    action: typeof source.action === 'string' && source.action ? source.action : base.action,
    stepDegrees: Math.max(1, Math.min(180, Number(source.stepDegrees) || base.stepDegrees)),
    mode,
    transition: Number.isFinite(transition) ? Math.max(0, transition) : base.transition,
  };
}

function readKey(input, code) {
  if (!input) return false;
  if (typeof input.isDown === 'function') return Boolean(input.isDown(code));
  if (typeof input.down === 'function') return Boolean(input.down(code));
  const keys = input.keys;
  if (keys instanceof Set) return keys.has(code);
  if (Array.isArray(keys)) return keys.includes(code);
  if (keys && typeof keys === 'object') return Boolean(keys[code]);
  return false;
}

function anyKey(input, codes = []) {
  for (const code of codes) {
    if (readKey(input, code)) return true;
  }
  return false;
}

function clampVector(x, y) {
  const length = Math.hypot(x, y);
  if (length > 1) return { x: x / length, y: y / length };
  return { x, y };
}

// Controller-provided actions are plain values on `input.actions` (or
// `input.padActions`), so the simulation never sees a Gamepad or Lux proxy.
function controllerAction(input, name) {
  const source = input?.padActions && typeof input.padActions === 'object'
    ? input.padActions
    : input?.actions;
  if (!source || typeof source !== 'object') return undefined;
  return source[name];
}

/**
 * Merge keyboard and controller held state into semantic actions.
 * Vector actions use {x: right, y: forward/up}; button actions are booleans.
 */
export function resolveActionState(input, config = defaultInputSection()) {
  const normalized = normalizeInputSection(config);
  const actions = {};
  for (const [name, action] of Object.entries(normalized.actions)) {
    if (action.type === 'vector2') {
      let x = 0;
      let y = 0;
      if (anyKey(input, action.keys.right)) x += 1;
      if (anyKey(input, action.keys.left)) x -= 1;
      if (anyKey(input, action.keys.up)) y += 1;
      if (anyKey(input, action.keys.down)) y -= 1;
      const pad = controllerAction(input, name);
      if (pad && typeof pad === 'object') {
        x += Number(pad.x) || 0;
        y += Number(pad.y) || 0;
      }
      actions[name] = clampVector(x, y);
    } else {
      const keyboard = anyKey(input, action.keys);
      const pad = controllerAction(input, name);
      actions[name] = keyboard || (typeof pad === 'number' ? pad > 0.5 : Boolean(pad));
    }
  }
  return actions;
}

export function actionPressed(actions, previous, name) {
  return Boolean(actions?.[name]) && !Boolean(previous?.[name]);
}

/** Camera ground basis from a camera yaw in radians (R_y convention). */
export function movementBasisFromYaw(yawRadians = 0) {
  const yaw = Number(yawRadians) || 0;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  // This engine's camera matrix uses local +X as screen right and +Z as the
  // look direction (lookAt x = up × forward). For a -Z-facing camera screen
  // right is world -X, so right = worldUp × forward = (fz, 0, -fx), NOT
  // forward × worldUp. The wrong cross order mirrored A/D.
  return {
    forward: [fx, 0, fz],
    right: [fz, 0, -fx],
  };
}

export function cameraGroundBasisFromMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 16) return movementBasisFromYaw(0);
  // Camera matrix columns: col0 = screen right, col2 = forward (look direction).
  let rx = Number(matrix[0]) || 0;
  let rz = Number(matrix[2]) || 0;
  let fx = Number(matrix[8]) || 0;
  let fz = Number(matrix[10]) || 0;
  const rLength = Math.hypot(rx, rz);
  const fLength = Math.hypot(fx, fz);
  if (rLength < 1e-6 && fLength < 1e-6) return movementBasisFromYaw(0);
  if (rLength >= 1e-6) { rx /= rLength; rz /= rLength; }
  if (fLength >= 1e-6) { fx /= fLength; fz /= fLength; }
  else {
    fx = rz;
    fz = -rx;
  }
  if (rLength < 1e-6) {
    rx = fz;
    rz = -fx;
  }
  return {
    forward: [fx, 0, fz],
    right: [rx, 0, rz],
  };
}

/** Yaw for an R_y matrix / node facing (local -Z front) in radians. */
export function yawFromMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 16) return 0;
  return Math.atan2(Number(matrix[8]) || 0, Number(matrix[10]) || 0);
}

/** Convert a semantic move vector to world XZ in the selected movement frame. */
export function movementFromActions(actions, {
  frame = 'world',
  cameraMatrix = null,
  cameraYaw = null,
  entityYawDegrees = 0,
} = {}) {
  const raw = actions?.move && typeof actions.move === 'object' ? actions.move : { x: 0, y: 0 };
  const vector = clampVector(Number(raw.x) || 0, Number(raw.y) || 0);
  if (Math.hypot(vector.x, vector.y) < 1e-9) return { x: 0, z: 0 };
  if (frame === 'camera') {
    const basis = Number.isFinite(Number(cameraYaw))
      ? movementBasisFromYaw(Number(cameraYaw))
      : cameraGroundBasisFromMatrix(cameraMatrix);
    return {
      x: basis.right[0] * vector.x + basis.forward[0] * vector.y,
      z: basis.right[2] * vector.x + basis.forward[2] * vector.y,
    };
  }
  if (frame === 'character') {
    const basis = movementBasisFromYaw((Number(entityYawDegrees) || 0) * Math.PI / 180);
    return {
      x: basis.right[0] * vector.x + basis.forward[0] * vector.y,
      z: basis.right[2] * vector.x + basis.forward[2] * vector.y,
    };
  }
  // World frame: right = +X, forward = -Z (legacy W/up behaviour).
  return { x: vector.x, z: -vector.y };
}

/** Human-readable binding summary for the inspector. */
export function actionBindingSummary(action) {
  if (!action) return '';
  if (action.type === 'vector2') {
    return `keys up/down/left/right · ${action.controller}`;
  }
  return `${action.keys.join(', ') || '—'} · ${action.controller.join(', ') || '—'}`;
}
