// Browser controller adapter over the vendored Lux-Pad 0.2.0 bundle.
//
// This is the only editor module that touches navigator.getGamepads() (through
// Lux-Pad). It maps the active controller into the same plain action snapshot
// the keyboard path produces, so runtime/game.js stays deterministic and never
// sees a Gamepad or Lux proxy. Hardware remap profiles stay in localStorage via
// Lux-Pad's ProfileStore, keyed by controller fingerprint.
import {
  createLuxPad,
  createActionMapping,
  mapController,
  createRemapSession,
  createProfileStore,
  applyProfile,
} from '../vendor/lux-pad.js';

function controllerStick(controller, alias = 'leftStick') {
  if (alias === 'dPad') {
    const pad = controller.dPad || { x: 0, y: 0 };
    return { x: Number(pad.x) || 0, y: Number(pad.y) || 0 };
  }
  const stick = alias === 'rightStick' ? controller.sticks?.right : controller.sticks?.left;
  return {
    x: Number(stick?.x) || 0,
    y: Number(stick?.y) || 0,
  };
}

function buildActionMapping(config) {
  const definition = {};
  const actions = config?.actions && typeof config.actions === 'object' ? config.actions : {};
  for (const [name, action] of Object.entries(actions)) {
    if (action?.type === 'vector2') {
      // Lux action mappings expose the left/right stick aliases; dPad is read
      // directly in readActions because it is a derived vector, not a canonical
      // input alias.
      if (action.controller !== 'dPad') definition[name] = 'leftStick';
    } else if (Array.isArray(action?.controller) && action.controller.length) {
      definition[name] = action.controller.slice();
    }
  }
  return Object.keys(definition).length ? createActionMapping(definition) : null;
}

export function createLuxPadInput(options = {}) {
  const storage = options.storage !== undefined
    ? options.storage
    : (typeof localStorage !== 'undefined' ? localStorage : null);
  let config = options.config || null;
  let mapping = buildActionMapping(config);
  let status = { connected: false, count: 0, controller: null };
  let active = null;
  let profileStore = null;
  if (storage) {
    try {
      profileStore = createProfileStore({ key: options.profileKey || 'setpiece-controller-profiles', storage });
    } catch {
      profileStore = null;
    }
  }

  const luxOptions = {
    sampleInterval: 0,
    deadzone: options.deadzone ?? 0.12,
  };
  if (options.navigator) luxOptions.navigator = options.navigator;
  if (options.window) luxOptions.window = options.window;
  if (options.now) luxOptions.now = options.now;
  if (options.requestAnimationFrame) luxOptions.requestAnimationFrame = options.requestAnimationFrame;
  if (options.cancelAnimationFrame) luxOptions.cancelAnimationFrame = options.cancelAnimationFrame;
  if (options.database !== undefined) luxOptions.database = options.database;
  if (options.definitions !== undefined) luxOptions.definitions = options.definitions;
  if (options.standardMapping !== undefined) luxOptions.standardMapping = options.standardMapping;

  const lux = createLuxPad(luxOptions);
  const listeners = [];

  const describe = (controller) => {
    if (!controller) return null;
    try {
      return {
        id: controller.id || '',
        name: controller.name || controller.type || 'Controller',
        type: controller.type || 'unknown',
        mappingSource: controller.mappingSource || '',
        index: controller.index ?? 0,
        fingerprint: controller.fingerprintKey || '',
      };
    } catch {
      return { id: '', name: 'Controller', type: 'unknown', mappingSource: '', index: 0, fingerprint: '' };
    }
  };

  const updateStatus = () => {
    let controllers = [];
    try {
      controllers = lux.getControllers ? lux.getControllers() : (lux.controllers || []);
    } catch {
      controllers = [];
    }
    active = controllers[0] || null;
    status = {
      connected: Boolean(active),
      count: controllers.length,
      controller: describe(active),
    };
    if (active && profileStore) {
      try {
        const profile = profileStore.loadForController(active);
        if (profile) applyProfile(active, profile);
      } catch {
        // A corrupt profile must never prevent controller input.
      }
    }
    options.onStatus?.(status);
    return status;
  };

  const listen = (event, handler) => {
    try {
      const off = lux.on?.(event, handler);
      if (typeof off === 'function') listeners.push(off);
    } catch {
      // Event subscriptions are optional on older/mock implementations.
    }
  };
  listen('connect', updateStatus);
  listen('disconnect', updateStatus);
  listen('controller', updateStatus);
  listen('controllerDisconnected', updateStatus);
  updateStatus();

  const setConfig = (nextConfig) => {
    config = nextConfig;
    mapping = buildActionMapping(config);
  };

  /** Sample the active controller once and return semantic action values. */
  const readActions = () => {
    if (!active && lux.refresh) {
      try { lux.refresh(); } catch { /* no controller yet */ }
      const controllers = lux.getControllers ? lux.getControllers() : (lux.controllers || []);
      if (controllers.length) {
        active = controllers[0];
        status = { connected: true, count: controllers.length, controller: describe(active) };
        options.onStatus?.(status);
      }
    }
    const controller = active;
    if (!controller || !config) return {};
    let mapped = controller;
    if (mapping) {
      try {
        mapped = mapController(controller, mapping);
      } catch {
        mapped = controller;
      }
    }
    const actions = {};
    const definitions = config.actions || {};
    for (const [name, action] of Object.entries(definitions)) {
      if (action?.type === 'vector2') {
        if (action.controller === 'dPad') {
          const pad = controllerStick(controller, 'dPad');
          actions[name] = { x: pad.x, y: -pad.y };
        } else {
          const stick = mapped.actions?.[name] || controllerStick(controller, action.controller || 'leftStick');
          actions[name] = {
            x: Math.max(-1, Math.min(1, Number(stick?.x) || 0)),
            // Lux-Pad normalizes +y down; gameplay actions use +y forward/up.
            y: Math.max(-1, Math.min(1, -(Number(stick?.y) || 0))),
          };
        }
      } else {
        const value = mapped.actions?.[name];
        actions[name] = typeof value === 'number' ? value > 0.5 : Boolean(value);
      }
    }
    return actions;
  };

  const controller = () => active;
  const statusInfo = () => ({ ...status });

  const saveProfile = () => {
    if (!active || !profileStore) return null;
    try {
      const session = createRemapSession(active, {
        requestAnimationFrame: options.requestAnimationFrame,
        cancelAnimationFrame: options.cancelAnimationFrame,
        pollInterval: 16,
      });
      const profile = session.toProfile();
      return profileStore.save(profile);
    } catch {
      return null;
    }
  };

  const resetProfile = () => {
    if (!active || !profileStore) return false;
    try {
      const fingerprint = active.fingerprintKey;
      return profileStore.remove(fingerprint);
    } catch {
      return false;
    }
  };

  const captureCanonical = async (timeout = 4000) => {
    if (!active) return null;
    try {
      const session = createRemapSession(active, {
        requestAnimationFrame: options.requestAnimationFrame,
        cancelAnimationFrame: options.cancelAnimationFrame,
        pollInterval: 16,
      });
      const raw = await session.captureNext({ timeout });
      return raw;
    } catch {
      return null;
    }
  };

  return {
    lux,
    readActions,
    setConfig,
    controller,
    status: statusInfo,
    saveProfile,
    resetProfile,
    captureCanonical,
    remapSession: () => (active ? createRemapSession(active, {
      requestAnimationFrame: options.requestAnimationFrame,
      cancelAnimationFrame: options.cancelAnimationFrame,
      pollInterval: 16,
    }) : null),
    destroy() {
      for (const off of listeners.splice(0)) {
        try { off(); } catch { /* ignore */ }
      }
      try { lux.destroy?.(); } catch { /* ignore */ }
      active = null;
      status = { connected: false, count: 0, controller: null };
      options.onStatus?.(status);
    },
  };
}
