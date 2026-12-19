// Shared deterministic timing functions for every animation track, camera
// clip, state-machine blend and camera-shot transition.
//
// Legacy names keep their exact historical curves (cubic easeIn/Out/InOut and
// `step` = hold) so existing documents sample bit-identically. New presets are
// standard CSS-like families, plus normalized cubic-bezier and steps specs:
//   'linear' | 'sineIn' ... | 'bounceOut'
//   { type: 'cubicBezier', x1, y1, x2, y2 }
//   { type: 'steps', count, position: 'start' | 'end' }
// No browser APIs or dependencies; the editor, runtime, Lili and tests all call
// evaluateEasing().

export const LEGACY_EASINGS = Object.freeze(['linear', 'step', 'easeIn', 'easeOut', 'easeInOut']);

export const EASING_PRESETS = Object.freeze([
  'linear',
  'step',
  'easeIn', 'easeOut', 'easeInOut',
  'sineIn', 'sineOut', 'sineInOut',
  'quadIn', 'quadOut', 'quadInOut',
  'cubicIn', 'cubicOut', 'cubicInOut',
  'quartIn', 'quartOut', 'quartInOut',
  'quintIn', 'quintOut', 'quintInOut',
  'expoIn', 'expoOut', 'expoInOut',
  'circIn', 'circOut', 'circInOut',
  'backIn', 'backOut', 'backInOut',
  'elasticIn', 'elasticOut', 'elasticInOut',
  'bounceIn', 'bounceOut', 'bounceInOut',
]);

const PRESET_SET = new Set(EASING_PRESETS);
const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

export function isEasingSpec(value) {
  if (typeof value === 'string') return PRESET_SET.has(value);
  if (!value || typeof value !== 'object') return false;
  if (value.type === 'cubicBezier') {
    return ['x1', 'y1', 'x2', 'y2'].every((key) => Number.isFinite(Number(value[key])))
      && Number(value.x1) >= 0 && Number(value.x1) <= 1
      && Number(value.x2) >= 0 && Number(value.x2) <= 1;
  }
  if (value.type === 'steps') {
    return Number.isInteger(Number(value.count)) && Number(value.count) >= 1;
  }
  return false;
}

/** Normalize any easing input into a stable string or plain spec object. */
export function normalizeEasing(value, fallback = 'linear') {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (PRESET_SET.has(trimmed)) return trimmed;
    const bezier = /^cubic-bezier\(\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\)$/.exec(trimmed);
    if (bezier) {
      return normalizeEasing({
        type: 'cubicBezier',
        x1: Number(bezier[1]),
        y1: Number(bezier[2]),
        x2: Number(bezier[3]),
        y2: Number(bezier[4]),
      }, fallback);
    }
    return PRESET_SET.has(fallback) ? fallback : 'linear';
  }
  if (value && typeof value === 'object') {
    if (value.type === 'cubicBezier') {
      const x1 = Number(value.x1);
      const y1 = Number(value.y1);
      const x2 = Number(value.x2);
      const y2 = Number(value.y2);
      if ([x1, y1, x2, y2].every(Number.isFinite)) {
        return {
          type: 'cubicBezier',
          x1: clamp01(x1),
          y1,
          x2: clamp01(x2),
          y2,
        };
      }
    }
    if (value.type === 'steps') {
      const count = Math.max(1, Math.min(256, Math.trunc(Number(value.count) || 1)));
      const position = value.position === 'start' ? 'start' : 'end';
      return { type: 'steps', count, position };
    }
  }
  return PRESET_SET.has(fallback) ? fallback : 'linear';
}

export function easingLabel(easing) {
  const spec = normalizeEasing(easing);
  if (typeof spec === 'string') return spec;
  if (spec.type === 'cubicBezier') {
    const round = (value) => Number(Number(value).toFixed(3));
    return `cubic-bezier(${round(spec.x1)}, ${round(spec.y1)}, ${round(spec.x2)}, ${round(spec.y2)})`;
  }
  return `steps(${spec.count}, ${spec.position})`;
}

export function isLinearEasing(easing) {
  const spec = normalizeEasing(easing);
  return spec === 'linear' || (spec?.type === 'cubicBezier'
    && spec.x1 === spec.y1 && spec.x2 === spec.y2);
}

// --- presets ---------------------------------------------------------------
const c1 = 1.70158;
const c3 = c1 + 1;
const c4 = (2 * Math.PI) / 3;
const c5 = (2 * Math.PI) / 4.5;

function bounceOut(t) {
  const n1 = 7.5625;
  const d1 = 2.75;
  let x = t;
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) {
    x -= 1.5 / d1;
    return n1 * x * x + 0.75;
  }
  if (x < 2.5 / d1) {
    x -= 2.25 / d1;
    return n1 * x * x + 0.9375;
  }
  x -= 2.625 / d1;
  return n1 * x * x + 0.984375;
}

function evaluatePreset(name, t) {
  switch (name) {
    // Historical legacy curves must stay bit-identical.
    case 'step': return 0;
    case 'easeIn': return t * t * t;
    case 'easeOut': return 1 - Math.pow(1 - t, 3);
    case 'easeInOut': return t < 0.5
      ? 4 * t * t * t
      : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'sineIn': return 1 - Math.cos((t * Math.PI) / 2);
    case 'sineOut': return Math.sin((t * Math.PI) / 2);
    case 'sineInOut': return -(Math.cos(Math.PI * t) - 1) / 2;
    case 'quadIn': return t * t;
    case 'quadOut': return 1 - (1 - t) * (1 - t);
    case 'quadInOut': return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    case 'cubicIn': return t * t * t;
    case 'cubicOut': return 1 - Math.pow(1 - t, 3);
    case 'cubicInOut': return t < 0.5
      ? 4 * t * t * t
      : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'quartIn': return t * t * t * t;
    case 'quartOut': return 1 - Math.pow(1 - t, 4);
    case 'quartInOut': return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;
    case 'quintIn': return t * t * t * t * t;
    case 'quintOut': return 1 - Math.pow(1 - t, 5);
    case 'quintInOut': return t < 0.5 ? 16 * t ** 5 : 1 - Math.pow(-2 * t + 2, 5) / 2;
    case 'expoIn': return t === 0 ? 0 : Math.pow(2, 10 * t - 10);
    case 'expoOut': return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
    case 'expoInOut': return t === 0 ? 0 : t === 1 ? 1 : t < 0.5
      ? Math.pow(2, 20 * t - 10) / 2
      : (2 - Math.pow(2, -20 * t + 10)) / 2;
    case 'circIn': return 1 - Math.sqrt(1 - Math.pow(t, 2));
    case 'circOut': return Math.sqrt(1 - Math.pow(t - 1, 2));
    case 'circInOut': return t < 0.5
      ? (1 - Math.sqrt(1 - Math.pow(2 * t, 2))) / 2
      : (Math.sqrt(1 - Math.pow(-2 * t + 2, 2)) + 1) / 2;
    case 'backIn': return c3 * t * t * t - c1 * t * t;
    case 'backOut': return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    case 'backInOut': return t < 0.5
      ? (Math.pow(2 * t, 2) * ((c1 + 1) * 2 * t - c1)) / 2
      : (Math.pow(2 * t - 2, 2) * ((c1 + 1) * (t * 2 - 2) + c1) + 2) / 2;
    case 'elasticIn': return t === 0 ? 0 : t === 1 ? 1 : -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * c4);
    case 'elasticOut': return t === 0 ? 0 : t === 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
    case 'elasticInOut': return t === 0 ? 0 : t === 1 ? 1 : t < 0.5
      ? -(Math.pow(2, 20 * t - 10) * Math.sin((20 * t - 11.125) * c5)) / 2
      : (Math.pow(2, -20 * t + 10) * Math.sin((20 * t - 11.125) * c5)) / 2 + 1;
    case 'bounceIn': return 1 - bounceOut(1 - t);
    case 'bounceOut': return bounceOut(t);
    case 'bounceInOut': return t < 0.5
      ? (1 - bounceOut(1 - 2 * t)) / 2
      : (1 + bounceOut(2 * t - 1)) / 2;
    case 'linear':
    default: return t;
  }
}

function bezierCoordinate(t, p1, p2) {
  const inv = 1 - t;
  return 3 * inv * inv * t * p1 + 3 * inv * t * t * p2 + t * t * t;
}

function bezierDerivative(t, p1, p2) {
  const inv = 1 - t;
  return 3 * inv * inv * p1 + 6 * inv * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

function cubicBezier(x1, y1, x2, y2, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // Newton first (fast when x' is well-conditioned), then bisection fallback.
  let t = x;
  for (let i = 0; i < 8; i++) {
    const error = bezierCoordinate(t, x1, x2) - x;
    if (Math.abs(error) < 1e-9) break;
    const slope = bezierDerivative(t, x1, x2);
    if (Math.abs(slope) < 1e-7) break;
    t = Math.max(0, Math.min(1, t - error / slope));
  }
  if (Math.abs(bezierCoordinate(t, x1, x2) - x) > 1e-7) {
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 28; i++) {
      t = (lo + hi) / 2;
      if (bezierCoordinate(t, x1, x2) < x) lo = t;
      else hi = t;
    }
  }
  return bezierCoordinate(t, y1, y2);
}

/** Evaluate one timing function at progress t (clamped to 0..1). */
export function evaluateEasing(easing, t) {
  const raw = Number(t);
  const value = Number.isFinite(raw) ? clamp01(raw) : 0;
  if (easing && typeof easing === 'object') {
    if (easing.type === 'cubicBezier') {
      return cubicBezier(Number(easing.x1) || 0, Number(easing.y1) || 0,
        Number(easing.x2) || 0, Number(easing.y2) || 0, value);
    }
    if (easing.type === 'steps') {
      const count = Math.max(1, Math.trunc(Number(easing.count) || 1));
      const start = easing.position === 'start';
      if (value >= 1) return 1;
      if (value <= 0) return start ? 1 / count : 0;
      const step = start
        ? Math.min(count, Math.floor(value * count) + 1)
        : Math.floor(value * count);
      return step / count;
    }
  }
  if (typeof easing === 'string' && PRESET_SET.has(easing)) {
    return evaluatePreset(easing, value);
  }
  return value;
}

/** Sampled curve points for timeline glyphs and editor curve editors. */
export function sampleEasingCurve(easing, steps = 24) {
  const count = Math.max(2, Math.trunc(Number(steps) || 24));
  const points = [];
  for (let i = 0; i <= count; i++) {
    const x = i / count;
    points.push({ x, y: evaluateEasing(easing, x) });
  }
  return points;
}

export function easingKind(easing) {
  const spec = normalizeEasing(easing);
  if (typeof spec === 'string') {
    if (spec === 'linear') return 'linear';
    if (spec === 'step') return 'step';
    if (/InOut$/.test(spec)) return 'inOut';
    if (/Out$/.test(spec)) return 'out';
    if (/In$/.test(spec)) return 'in';
    return 'custom';
  }
  return spec.type;
}
