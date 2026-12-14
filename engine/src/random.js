// Deterministic PRNG for simulation and export.
//
// The game loop must never read Math.random or wall-clock time: editor Play,
// replay and the exported Lili game have to agree bit-for-bit for the same seed
// and inputs. Mulberry32 is small, fast and returns a packed 32-bit state that
// is trivial to serialize in a snapshot.

export function hashSeed(seed) {
  let value = Number(seed) || 0;
  value = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
  return (value ^ (value >>> 16)) >>> 0;
}

export function createRng(seed = 1) {
  let state = hashSeed(seed);
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    /** Fractional number in [min, max). */
    range(min, max) {
      return min + (max - min) * next();
    },
    getState: () => state,
    setState(value) {
      state = (Number(value) || 0) >>> 0;
    },
  };
}
