// Editor Play controller.
//
// The simulation lives in runtime/game.js and never mutates the authored scene:
// Play renders entities through a per-frame matrix override map, and Stop drops
// the session and restores the saved view. The loop uses requestAnimationFrame
// only to feed wall time into the fixed-step accumulator; `stepFixed` inside
// the game is the deterministic clock shared with the exported Lili game.

import { createGame } from '../../runtime/game.js';

const GAMEPLAY_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space',
]);

export function createPlayController({
  getState,
  buildDocument,
  enterView,
  restoreView,
  renderNow,
  onStateChange,
}) {
  const state = getState();
  const keys = new Set();
  const input = { keys };
  let session = null;
  let raf = 0;
  let lastTime = null;

  const keyDown = (event) => {
    if (!session?.active) return;
    if (!GAMEPLAY_KEYS.has(event.code)) return;
    event.preventDefault();
    event.stopPropagation();
    keys.add(event.code);
  };
  const keyUp = (event) => {
    if (!session?.active) return;
    if (!GAMEPLAY_KEYS.has(event.code)) return;
    event.preventDefault();
    event.stopPropagation();
    keys.delete(event.code);
  };
  const blur = () => keys.clear();

  const applyRenderMap = (alpha = 1) => {
    if (!session) return null;
    const renderState = session.game.renderState(alpha);
    const map = new Map();
    for (const entity of renderState.entities) map.set(entity.id, entity);
    session.renderMap = map;
    session.renderState = renderState;
    return renderState;
  };

  const frame = (now) => {
    if (!session?.active || session.paused) {
      raf = 0;
      return;
    }
    if (lastTime == null) lastTime = now;
    const dt = Math.max(0, Math.min(0.1, (now - lastTime) / 1000));
    lastTime = now;
    session.game.step(dt);
    const alpha = session.game.fixedStep > 0
      ? Math.min(0.999, session.game.accumulator / session.game.fixedStep)
      : 1;
    applyRenderMap(alpha);
    renderNow();
    raf = requestAnimationFrame(frame);
  };

  const startLoop = () => {
    if (raf) cancelAnimationFrame(raf);
    lastTime = null;
    raf = requestAnimationFrame(frame);
  };

  const stopLoop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastTime = null;
  };

  async function start() {
    if (session?.active) return session;
    const doc = await buildDocument();
    const savedView = JSON.parse(JSON.stringify(state.view));
    const game = createGame({ scene: doc, input });
    session = {
      active: true,
      paused: false,
      game,
      doc,
      savedView,
      renderMap: new Map(),
      renderState: null,
      startedAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
    state.playback = session;
    keys.clear();
    applyRenderMap(1);
    enterView(session);
    window.addEventListener('keydown', keyDown, true);
    window.addEventListener('keyup', keyUp, true);
    window.addEventListener('blur', blur);
    startLoop();
    onStateChange?.(stateInfo());
    return session;
  }

  function pause() {
    if (!session?.active || session.paused) return false;
    session.paused = true;
    stopLoop();
    onStateChange?.(stateInfo());
    return true;
  }

  function resume() {
    if (!session?.active || !session.paused) return false;
    session.paused = false;
    startLoop();
    onStateChange?.(stateInfo());
    return true;
  }

  function togglePause() {
    if (!session?.active) return false;
    return session.paused ? resume() : pause();
  }

  function stop() {
    if (!session) return null;
    const snapshot = session.game.snapshot();
    session.active = false;
    stopLoop();
    window.removeEventListener('keydown', keyDown, true);
    window.removeEventListener('keyup', keyUp, true);
    window.removeEventListener('blur', blur);
    keys.clear();
    const savedView = session.savedView;
    state.playback = null;
    session = null;
    restoreView(savedView);
    onStateChange?.(stateInfo());
    return snapshot;
  }

  function setInput(codes = []) {
    keys.clear();
    for (const code of codes) keys.add(String(code));
  }

  // Deterministic test hook: run an exact number of fixed steps and render the
  // resulting pose. Works while paused, so two runs can be compared without
  // depending on real-time frame timing.
  function advance(steps = 1) {
    if (!session) return null;
    for (let index = 0; index < steps; index++) session.game.stepFixed();
    applyRenderMap(1);
    renderNow();
    return session.game.snapshot();
  }

  function stateInfo() {
    if (!session) {
      return {
        active: false,
        paused: false,
        time: 0,
        stepCount: 0,
        level: null,
        player: null,
      };
    }
    const player = session.game.player;
    const cameraState = session.game.cameraState();
    return {
      active: true,
      paused: session.paused,
      time: session.game.clock,
      stepCount: session.game.stepCount,
      fixedStep: session.game.fixedStep,
      level: session.game.level,
      accumulator: session.game.accumulator,
      player: player ? { id: player.id, x: player.x, y: player.y, z: player.z } : null,
      entities: session.game.activeEntities().length,
      cameraId: cameraState.cameraId,
      cameraAnimation: cameraState.animation,
      cameraAttached: cameraState.attached === true,
      cameraAttachment: cameraState.attachment || null,
      camera: {
        id: cameraState.camera?.id || cameraState.cameraId,
        matrix: cameraState.camera?.matrix?.slice() || null,
        lens: cameraState.camera?.lens || 'perspective',
        fov: cameraState.camera?.fov ?? 48,
        warp: cameraState.camera?.warp ?? 0.5,
        orthoHeight: cameraState.camera?.orthoHeight ?? 360,
        resolution: cameraState.camera?.resolution?.slice() || [1280, 960],
        attached: cameraState.attached === true,
        attachment: cameraState.attachment || null,
      },
      snapshot: session.game.snapshot(),
    };
  }

  return {
    start,
    pause,
    resume,
    togglePause,
    stop,
    setInput,
    advance,
    stateInfo,
    isActive: () => Boolean(session?.active),
    isPaused: () => Boolean(session?.paused),
    getSession: () => session,
  };
}
