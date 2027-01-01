// Camera graph post-processing bridge.
//
// Loaded lazily by the scene editor only when a camera output graph is wired,
// so the material graph bundle and the main editor keep their existing fast
// startup. GPU path compiles the Camera output sockets to a WebGL2 full-screen
// shader; CPU path is the shared graph evaluator fallback (also used by tests).

import { renderCameraGraphData } from './evaluate.js';
import { compileCameraShader, createCameraGraphRenderer } from './compile-glsl.js';

export function compileCameraGraphShader(graphDoc) {
  return compileCameraShader(graphDoc);
}

export function createCameraOutputRenderer(canvasOverride = null) {
  const renderer = createCameraGraphRenderer(canvasOverride);
  if (!renderer) return null;
  return {
    canvas: renderer.canvas,
    available: true,
    render(sourceCanvas, graphDoc, time = 0) {
      const shader = compileCameraShader(graphDoc);
      if (!shader) return null;
      return renderer.render(shader, sourceCanvas, time);
    },
    dispose() {
      renderer.dispose();
    },
  };
}

export function renderCameraGraphCpu(sourceCanvas, graphDoc, {
  time = 0,
  width = null,
  height = null,
  canvas: outCanvas = null,
} = {}) {
  if (!sourceCanvas) return null;
  let source = null;
  if (sourceCanvas.data && Number(sourceCanvas.width) > 0 && Number(sourceCanvas.height) > 0) {
    source = sourceCanvas;
  } else {
    const context = sourceCanvas.getContext?.('2d', { willReadFrequently: true });
    if (!context) return null;
    const w = Math.max(1, Math.round(sourceCanvas.width || 1));
    const h = Math.max(1, Math.round(sourceCanvas.height || 1));
    source = context.getImageData(0, 0, w, h);
  }
  const result = renderCameraGraphData(graphDoc, source, {
    time,
    width: width || source.width,
    height: height || source.height,
  });
  if (!result) return null;
  const out = outCanvas || document.createElement('canvas');
  out.width = result.width;
  out.height = result.height;
  out.getContext('2d').putImageData(
    new ImageData(new Uint8ClampedArray(result.data), result.width, result.height),
    0, 0,
  );
  return out;
}
