// Shared browser plumbing and image metrics for the GPU checks.
//
// WebGPU needs a secure context, so these harnesses serve the workspace from
// http://localhost rather than the synthetic viewer.local origin. The existing
// runtime check keeps its own origin; this helper is only for GPU work.

import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.wgsl': 'text/plain; charset=utf-8',
};

export async function startWorkspaceServer(root = process.cwd()) {
  const server = createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const full = normalize(join(root, pathname));
    if (!full.startsWith(root)) {
      response.writeHead(403);
      response.end('forbidden');
      return;
    }
    try {
      const body = await readFile(full);
      response.writeHead(200, {
        'content-type': MIME[extname(full)] || 'application/octet-stream',
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://localhost:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/**
 * Serve the workspace to a page from the synthetic viewer.local origin.
 * Used to prove that a WebGPU request on an insecure origin falls back to the
 * playable WebGL2 backend instead of failing to boot.
 */
export async function interceptWorkspace(page, root = process.cwd()) {
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.hostname !== 'viewer.local') return request.abort();
    const pathname = decodeURIComponent(url.pathname);
    const full = normalize(join(root, pathname));
    if (!full.startsWith(root)) return request.abort();
    try {
      request.respond({
        status: 200,
        contentType: MIME[extname(full)] || 'application/octet-stream',
        body: await readFile(full),
      });
    } catch {
      request.respond({ status: 404, body: 'not found' });
    }
  });
}

export function launchWebGLBrowser() {
  return puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu-sandbox',
      // Fallback only; Chrome still prefers a hardware adapter when one is
      // exposed. The CI sandbox has no GPU, so this is what runs there.
      '--enable-unsafe-swiftshader',
      '--no-proxy-server',
      '--force-color-profile=srgb',
    ],
  });
}

/**
 * Hardware-first browser. Unlike launchGpuBrowser this does not force the
 * SwiftShader Vulkan backend; Chrome uses hardware when available and falls
 * back to SwiftShader only if it has no usable adapter. Use it for local
 * performance measurements, not for deterministic CI parity.
 */
export function launchHardwareGpuBrowser() {
  return puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu-sandbox',
      '--enable-unsafe-swiftshader',
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      // Keep the ANGLE Vulkan path for canvas presentation, but do not pin it
      // to the software Vulkan driver.
      '--use-angle=vulkan',
      '--no-proxy-server',
      '--force-color-profile=srgb',
    ],
  });
}

export async function readGpuInfo(page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { powerPreference: 'high-performance' });
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = debug
      ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      : null;
    return {
      webgl2: Boolean(gl),
      webglRenderer: renderer,
      software: Boolean(renderer && /swiftshader|llvmpipe|software/i.test(renderer)),
    };
  });
}

export function launchGpuBrowser() {
  return puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu-sandbox',
      '--enable-unsafe-swiftshader',
      '--enable-unsafe-webgpu',
      // Canvas presentation through SwiftShader needs the Vulkan path; without
      // it the device is destroyed on the first present even though compute
      // and readback work.
      '--enable-features=Vulkan',
      '--use-vulkan=swiftshader',
      '--use-angle=vulkan',
      '--no-proxy-server',
      '--force-color-profile=srgb',
    ],
  });
}

function luminance(data, index) {
  return 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
}

function ssim(a, b, width, height) {
  const block = 8;
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  let total = 0;
  let count = 0;
  for (let by = 0; by + block <= height; by += block) {
    for (let bx = 0; bx + block <= width; bx += block) {
      let sumA = 0;
      let sumB = 0;
      let sumAA = 0;
      let sumBB = 0;
      let sumAB = 0;
      for (let y = 0; y < block; y++) {
        for (let x = 0; x < block; x++) {
          const index = ((by + y) * width + bx + x) * 4;
          const va = luminance(a, index);
          const vb = luminance(b, index);
          sumA += va;
          sumB += vb;
          sumAA += va * va;
          sumBB += vb * vb;
          sumAB += va * vb;
        }
      }
      const n = block * block;
      const meanA = sumA / n;
      const meanB = sumB / n;
      const varA = sumAA / n - meanA * meanA;
      const varB = sumBB / n - meanB * meanB;
      const covariance = sumAB / n - meanA * meanB;
      total += ((2 * meanA * meanB + C1) * (2 * covariance + C2))
        / ((meanA * meanA + meanB * meanB + C1) * (varA + varB + C2));
      count += 1;
    }
  }
  return count ? total / count : 1;
}

/**
 * Compare two straight RGBA buffers at the same size.
 *
 * Reports the three numbers the project uses for parity: SSIM, MAE and the
 * percentage of pixels whose worst channel is more than 48 levels off. Alpha
 * error is separate because a coverage difference at a transparent edge is
 * meaningful even when the RGB values are both zero.
 */
export function compareRGBA(a, b, width, height) {
  let sumAbs = 0;
  let sumSq = 0;
  let alphaAbs = 0;
  let over48 = 0;
  let samples = 0;
  for (let index = 0; index < width * height * 4; index += 4) {
    let worst = 0;
    for (let channel = 0; channel < 3; channel++) {
      const delta = Math.abs(a[index + channel] - b[index + channel]);
      sumAbs += delta;
      sumSq += delta * delta;
      if (delta > worst) worst = delta;
      samples += 1;
    }
    alphaAbs += Math.abs(a[index + 3] - b[index + 3]);
    if (worst > 48) over48 += 1;
  }
  return {
    width,
    height,
    ssim: +ssim(a, b, width, height).toFixed(6),
    mae: +(samples ? sumAbs / samples : 0).toFixed(4),
    rmse: +(samples ? Math.sqrt(sumSq / samples) : 0).toFixed(4),
    pctOver48: +((over48 / (width * height)) * 100).toFixed(4),
    alphaMae: +(samples ? alphaAbs / (width * height) : 0).toFixed(4),
  };
}

export function dataUrlToBuffer(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('not a data URL');
  return Buffer.from(dataUrl.slice(comma + 1), 'base64');
}
