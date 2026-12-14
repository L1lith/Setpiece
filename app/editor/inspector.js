// Inspector value formatting and parsing helpers.
//
// The DOM binding stays in scene3d; this module owns the number formatting and
// the pure parse/compare rules so property writes and tests agree on rounding
// and scale clamping.

export function roundText(value) {
  return String(Math.round(value * 100) / 100);
}

export function closeNumbers(a, b, epsilon = 0.006) {
  return a.every((value, index) => Math.abs(value - b[index]) <= epsilon);
}

export function parseTransformInputs(positionValues, rotationValues, scaleValues) {
  return {
    position: positionValues.map((value) => Number(value) || 0),
    rotation: rotationValues.map((value) => Number(value) || 0),
    scale: scaleValues.map((value) => Math.max(0.001, Math.abs(Number(value) || 0))),
  };
}

export function transformMatches(current, next, epsilon = 0.006) {
  return closeNumbers(next.position, current.position, epsilon)
    && closeNumbers(next.rotation, current.rotation, epsilon)
    && closeNumbers(next.scale, current.scale, epsilon);
}
