// On-demand render scheduling.
//
// One pending rAF per state; every request clamps to the drag quality budget
// and the pending frame takes the minimum requested quality so a full-quality
// material tick cannot leapfrog a drag preview
// (docs/invariants/performance.md 119). The actual
// drawing stays in scene3d; this module owns only the queue.

export function requestFrameRender(state, quality, renderFn) {
  let nextQuality = quality;
  if (state.dragging && nextQuality > state.dragQuality) nextQuality = state.dragQuality;
  state.pendingQuality = state.pendingQuality == null
    ? nextQuality
    : Math.min(state.pendingQuality, nextQuality);
  if (state.raf) return;
  state.raf = requestAnimationFrame(() => {
    state.raf = null;
    const next = state.pendingQuality == null ? 1 : state.pendingQuality;
    state.pendingQuality = null;
    renderFn(next);
  });
}

export function fullRenderRequest(state, renderFn) {
  state.pendingQuality = 1;
  if (state.raf) {
    cancelAnimationFrame(state.raf);
    state.raf = null;
  }
  state.raf = requestAnimationFrame(() => {
    state.raf = null;
    const next = state.pendingQuality == null ? 1 : state.pendingQuality;
    state.pendingQuality = null;
    renderFn(next);
  });
}
