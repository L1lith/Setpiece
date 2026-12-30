// Pick the Inkscape that parity is measured against.
//
// The reference must be the newest build we have, because the corpus records
// what a *specific* Inkscape version does — several notes in docs/invariants/ exist
// only because 1.2.2 and 1.4.2 disagree. `/usr/bin/inkscape` here is 1.2.2 and
// used to win by default, which silently changed the probe suite from 0.9998 to
// 0.9756 and would have been read as a regression in our renderer.
//
// Order of preference:
//   1. INKSCAPE_BIN, verbatim — an explicit override always wins.
//   2. The newest of vendor/ink14/inkscape and `inkscape` on PATH, but never
//      anything below 1.4.
// Anything older than 1.4 is rejected outright rather than used quietly.
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MIN_MAJOR = 1;
export const MIN_MINOR = 4;

/** @returns {{bin:string, version:string, major:number, minor:number}|null} */
function probe(bin) {
  if (!bin) return null;
  try {
    if (bin.includes('/')) {
      if (!existsSync(bin)) return null;
      accessSync(bin, constants.X_OK);
    }
    const out = execFileSync(bin, ['--version'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 60000,
    }).toString();
    const m = /(\d+)\.(\d+)/.exec(out);
    if (!m) return null;
    return {
      bin,
      version: (out.trim().split('\n')[0] || '').replace(/^Inkscape\s+/i, ''),
      major: Number(m[1]),
      minor: Number(m[2]),
    };
  } catch {
    return null;
  }
}

const newer = (a, b) => {
  if (!a) return b;
  if (!b) return a;
  if (b.major !== a.major) return b.major > a.major ? b : a;
  return b.minor > a.minor ? b : a;
};

let cached = null;

/** Resolve the reference Inkscape. INKSCAPE_BIN, when set, is used verbatim. */
export function resolveInkscape() {
  if (cached) return cached;
  const override = process.env.INKSCAPE_BIN;
  if (override) {
    const found = probe(override);
    if (found) {
      cached = found;
      return found;
    }
    throw new Error(`INKSCAPE_BIN=${override} is not a usable Inkscape`);
  }
  const candidates = [join(ROOT, 'vendor/ink14/inkscape'), 'inkscape'];
  let best = null;
  const rejected = [];
  for (const bin of candidates) {
    const found = probe(bin);
    if (!found) continue;
    if (found.major < MIN_MAJOR || (found.major === MIN_MAJOR && found.minor < MIN_MINOR)) {
      rejected.push(`${bin} (${found.version})`);
      continue;
    }
    best = newer(best, found);
  }
  if (!best) {
    const why = rejected.length
      ? ` only older builds found: ${rejected.join(', ')}`
      : '';
    throw new Error(`no Inkscape ${MIN_MAJOR}.${MIN_MINOR}+ found;${why}. Set INKSCAPE_BIN.`);
  }
  cached = best;
  return best;
}

/** Convenience for tools that only need the path. */
export function inkscapeBin() {
  return resolveInkscape().bin;
}
