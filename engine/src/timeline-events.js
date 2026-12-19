// Deterministic timeline event firing for animation and camera clips.
//
// Events are point markers (duration 0) or intervals with optional endAction.
// The simulation advances them on the fixed clock; loop wrap is handled by
// splitting the crossed interval into [from, duration] + [0, to]. Fired events
// are returned in (time, list-order, start-before-end) order, so replay, editor
// Play, the Lili renderer and offline video agree bit-for-bit.

export function createTimelineEventTrackers() {
  return new Map();
}

function collectCrossings(events, from, to, includeStart, fired) {
  const start = Number(from) || 0;
  const end = Number(to) || 0;
  if (end < start - 1e-9) return;
  const items = Array.isArray(events) ? events : [];
  const candidates = [];
  items.forEach((event, index) => {
    if (!event) return;
    const time = Number(event.time) || 0;
    const startHit = includeStart
      ? (time >= start - 1e-9 && time <= end + 1e-9)
      : (time > start + 1e-9 && time <= end + 1e-9);
    if (startHit) {
      candidates.push({ time, index, order: 0, edge: 'start', event, action: event.action });
    }
    const duration = Math.max(0, Number(event.duration) || 0);
    if (duration > 1e-9 && event.endAction) {
      const endTime = time + duration;
      const endHit = includeStart
        ? (endTime >= start - 1e-9 && endTime <= end + 1e-9)
        : (endTime > start + 1e-9 && endTime <= end + 1e-9);
      if (endHit) {
        candidates.push({ time: endTime, index, order: 1, edge: 'end', event, action: event.endAction });
      }
    }
  });
  candidates.sort((a, b) => (a.time - b.time) || (a.index - b.index) || (a.order - b.order));
  for (const candidate of candidates) {
    fired.push({
      edge: candidate.edge,
      event: candidate.event,
      action: candidate.action || null,
      time: candidate.time,
    });
  }
}

/**
 * Pure crossing test between clip times `from` and `to`.
 * `includeStart` is used when a clip begins/restarts (t = 0 events fire).
 * `loop` + `duration` treat `to < from` as a wrap around the clip duration.
 */
export function fireClipEvents(events, from, to, options = {}) {
  const fired = [];
  const start = Math.max(0, Number(from) || 0);
  const end = Math.max(0, Number(to) || 0);
  const loop = options.loop === true;
  const duration = Math.max(1e-6, Number(options.duration) || 1);
  const includeStart = options.includeStart === true;
  if (loop && end < start - 1e-9) {
    collectCrossings(events, start, duration, false, fired);
    collectCrossings(events, 0, end, true, fired);
    return fired;
  }
  collectCrossings(events, start, end, includeStart, fired);
  return fired;
}

/**
 * Advance one clip's tracker and fire crossings up to `nextTime`.
 * `key` should identify the playback owner + clip (and state name for machines).
 * `restart` starts a fresh playback (t = 0 events fire again).
 */
export function updateTimelineEventTracker(trackers, key, events, nextTime, options = {}) {
  if (!(trackers instanceof Map)) return [];
  const duration = Math.max(1e-6, Number(options.duration) || 1);
  const loop = options.loop === true;
  const time = Math.max(0, Number(nextTime) || 0);
  const previous = trackers.get(key);
  if (!previous || options.restart === true) {
    trackers.set(key, { time, duration, loop });
    return fireClipEvents(events, 0, time, {
      loop: false,
      duration,
      includeStart: true,
    });
  }
  if (!loop && time < previous.time - 1e-9) {
    // One-shot clip restarted from zero.
    trackers.set(key, { time, duration, loop });
    return fireClipEvents(events, 0, time, { loop: false, duration, includeStart: true });
  }
  const result = loop
    ? fireClipEvents(events, previous.time, time, { loop: true, duration, includeStart: false })
    : fireClipEvents(events, previous.time, time, { loop: false, duration, includeStart: false });
  trackers.set(key, { time, duration, loop });
  return result;
}

export function resetTimelineEventTracker(trackers, key) {
  trackers?.delete?.(key);
}

export function timelineEventSummary(event) {
  if (!event) return '';
  const action = event.action?.type || 'none';
  return event.duration > 0
    ? `${event.name || event.id} · ${action} · ${Number(event.duration).toFixed(2)}s`
    : `${event.name || event.id} · ${action}`;
}
