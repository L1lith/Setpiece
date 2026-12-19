// Minimal deterministic state machine over animation clips.
//
// States map to clips, transitions read bool/number/trigger parameters, and a
// transition's blend time cross-fades the previous clip into the new one. The
// evaluator is plain data so the editor, editor Play and the Lili game can all
// run the same object graph.
import { evaluateEasing, normalizeEasing } from './easing.js';

function conditionPasses(condition, parameters) {
  const value = parameters[condition.parameter];
  switch (condition.op) {
    case 'trigger': return value === true;
    case '!=': return value !== condition.value;
    case '>': return Number(value) > Number(condition.value);
    case '>=': return Number(value) >= Number(condition.value);
    case '<': return Number(value) < Number(condition.value);
    case '<=': return Number(value) <= Number(condition.value);
    case '==':
    default: return value === condition.value;
  }
}

export function createStateMachine(machine, options = {}) {
  const clips = options.clips instanceof Map
    ? options.clips
    : new Map((options.clips || []).map((clip) => [clip.id, clip]));
  const parameters = {};
  for (const parameter of machine?.parameters || []) {
    parameters[parameter.name] = parameter.type === 'number'
      ? Number(parameter.default) || 0
      : Boolean(parameter.default);
  }
  const states = new Map((machine?.states || []).map((state) => [state.name, state]));
  const defaultState = states.has(machine?.defaultState)
    ? machine.defaultState
    : (machine?.states?.[0]?.name || '');
  let state = defaultState;
  let stateTime = 0;
  let previousState = null;
  let previousTime = 0;
  let blendRemaining = 0;
  let blendDuration = 0;
  let blendEasing = normalizeEasing(machine?.defaultBlendEasing ?? 'linear');
  const defaultBlend = Math.max(0, Number(machine?.defaultBlend) || 0);
  const firedTriggers = new Set();

  const clipFor = (stateName) => {
    const mapping = states.get(stateName);
    return mapping?.clip ? clips.get(mapping.clip) || null : null;
  };

  const switchState = (next, transition = null) => {
    if (!states.has(next) || next === state) return false;
    previousState = state;
    previousTime = stateTime;
    state = next;
    stateTime = 0;
    // An explicit transition blend wins; otherwise the machine's default blend
    // interpolates automatically (AI-style state transitions without authoring
    // a duration on every edge). A transition without either snaps.
    blendDuration = Math.max(0, Number(transition?.blend ?? defaultBlend) || 0);
    blendRemaining = blendDuration;
    blendEasing = normalizeEasing(transition?.easing ?? machine?.defaultBlendEasing ?? 'linear');
    return true;
  };

  const feed = (values = {}) => {
    for (const parameter of machine?.parameters || []) {
      if (!(parameter.name in values)) continue;
      const value = values[parameter.name];
      parameters[parameter.name] = parameter.type === 'number'
        ? Number(value) || 0
        : Boolean(value);
    }
    // Common gameplay feeds are available to transitions even when a machine
    // did not declare them, which keeps simple state lists authorable.
    for (const key of ['speed', 'grounded', 'moving', 'jumping']) {
      if (key in values) parameters[key] = values[key];
    }
  };

  const update = (dt, values = {}) => {
    feed(values);
    stateTime += dt;
    if (previousState) previousTime += dt;
    if (blendRemaining > 0) blendRemaining = Math.max(0, blendRemaining - dt);
    for (const transition of machine?.transitions || []) {
      if (transition.from !== state) continue;
      const conditions = transition.conditions || [];
      if (!conditions.length || conditions.every((condition) => conditionPasses(condition, parameters))) {
        if (switchState(transition.to, transition)) {
          // A trigger condition is consumed by the transition that uses it.
          for (const condition of conditions) {
            if (condition.op === 'trigger') {
              parameters[condition.parameter] = false;
              firedTriggers.delete(condition.parameter);
            }
          }
          break;
        }
      }
    }
    return state;
  };

  const sample = () => {
    const currentClip = clipFor(state);
    const previousClip = previousState ? clipFor(previousState) : null;
    const mapping = states.get(state);
    return {
      state,
      clip: currentClip,
      time: stateTime,
      speed: Number(mapping?.speed) || 1,
      loop: mapping?.loop !== false,
      previousClip,
      previousTime,
      blend: blendDuration,
      blendRemaining,
      blendEasing,
    };
  };

  return {
    machine,
    parameters,
    update,
    sample,
    trigger(name) {
      if (name in parameters) parameters[name] = true;
      firedTriggers.add(name);
    },
    setParameter(name, value) {
      parameters[name] = value;
    },
    get state() { return state; },
    get stateTime() { return stateTime; },
    snapshot() {
      return {
        state,
        stateTime,
        parameters: { ...parameters },
        blendRemaining,
        blendEasing,
        previousState,
        previousTime,
      };
    },
  };
}

export function machineForObject(machines, objectId) {
  return (machines || []).find((machine) => machine.objectId === objectId) || null;
}

export function stateMachineBlendWeight(mapping) {
  if (!mapping || !(mapping.blend > 0) || !(mapping.blendRemaining > 0)) return 0;
  const raw = 1 - mapping.blendRemaining / Math.max(1e-9, mapping.blend);
  return evaluateEasing(mapping.blendEasing ?? 'linear', raw);
}
