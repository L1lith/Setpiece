// Alpha-mask silhouette tracing for extrusion.
//
// A filled pixel contributes its exposed sides as directed boundary edges.
// Walking those edges gives closed contours in pixel coordinates; a tolerance
// pass removes the staircase so one extrusion does not create hundreds of
// useless side quads.

const DIRECTIONS = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
];

function directionIndex(dx, dy) {
  const index = DIRECTIONS.findIndex(([x, y]) => x === dx && y === dy);
  return index < 0 ? 0 : index;
}

function traceBoundary(width, height, inside, start) {
  const points = [];
  let current = start;
  let backtrack = { x: start.x - 1, y: start.y };
  let guard = width * height * 4;
  while (guard-- > 0) {
    points.push({ x: current.x + 0.5, y: current.y + 0.5 });
    const backIndex = directionIndex(backtrack.x - current.x, backtrack.y - current.y);
    let found = null;
    let foundIndex = -1;
    for (let step = 1; step <= 8; step++) {
      const index = (backIndex + step) % 8;
      const [dx, dy] = DIRECTIONS[index];
      const nx = current.x + dx;
      const ny = current.y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || !inside(nx, ny)) continue;
      found = { x: nx, y: ny };
      foundIndex = index;
      break;
    }
    if (!found) break;
    backtrack = {
      x: current.x + DIRECTIONS[(foundIndex + 7) % 8][0],
      y: current.y + DIRECTIONS[(foundIndex + 7) % 8][1],
    };
    current = found;
    if (current.x === start.x && current.y === start.y && points.length > 3) break;
  }
  return points;
}

/**
 * Flood fill one 8-connected component and mark it.
 *
 * Index based, over typed arrays: the first version kept a Set of "x,y"
 * strings plus one object per pixel. On the Skulltula's 2048 px alpha mask that
 * was ~1.5 M strings and objects per component and took 9 s; the same walk over
 * a Uint8Array mask and an Int32Array queue is two orders of magnitude cheaper.
 * Returns the row-major smallest index, which is the topmost-leftmost pixel —
 * a valid start for the boundary walk.
 */
function floodComponent(width, height, mask, startIndex, wantFilled, mark, queue) {
  let head = 0;
  let tail = 0;
  queue[tail++] = startIndex;
  mark[startIndex] = 1;
  let start = startIndex;
  while (head < tail) {
    const index = queue[head++];
    if (index < start) start = index;
    const x = index % width;
    const y = (index - x) / width;
    for (let d = 0; d < 8; d++) {
      const nx = x + DIRECTIONS[d][0];
      const ny = y + DIRECTIONS[d][1];
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (mark[next]) continue;
      if ((mask[next] === 1) !== wantFilled) continue;
      mark[next] = 1;
      queue[tail++] = next;
    }
  }
  return start;
}

export function traceAlphaContours(image, { threshold = 8, minArea = 4 } = {}) {
  const { width, height, data } = image;
  const total = width * height;
  const mask = new Uint8Array(total);
  for (let index = 0; index < total; index++) {
    mask[index] = data[index * 4 + 3] > threshold ? 1 : 0;
  }
  const filledAt = (x, y) => (
    x >= 0 && x < width && y >= 0 && y < height && mask[y * width + x] === 1
  );
  const emptyAt = (x, y) => (
    x >= 0 && x < width && y >= 0 && y < height && mask[y * width + x] === 0
  );
  const queue = new Int32Array(total);
  const contours = [];
  const addContour = (points) => {
    if (points.length < 3) return;
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      area += a.x * b.y - b.x * a.y;
    }
    if (Math.abs(area) / 2 < minArea) return;
    contours.push({ points, area: area / 2 });
  };
  const startPoint = (index) => ({
    x: index % width,
    y: (index - (index % width)) / width,
  });

  // Outer boundary of every 8-connected foreground component.
  const foreground = new Uint8Array(total);
  for (let index = 0; index < total; index++) {
    if (foreground[index] || mask[index] !== 1) continue;
    const start = floodComponent(width, height, mask, index, true, foreground, queue);
    addContour(traceBoundary(width, height, filledAt, startPoint(start)));
  }

  // Background components that reach the image border are outside the artwork;
  // the rest are holes, whose boundaries also need side walls or the extrusion
  // is visibly open through every eye socket and enclosed cut-out.
  const background = new Uint8Array(total);
  const border = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 0; y < height; y++) border.push(y * width, y * width + width - 1);
  for (const index of border) {
    if (background[index] || mask[index] === 1) continue;
    floodComponent(width, height, mask, index, false, background, queue);
  }
  for (let index = 0; index < total; index++) {
    if (background[index] || mask[index] === 1) continue;
    const start = floodComponent(width, height, mask, index, false, background, queue);
    addContour(traceBoundary(width, height, emptyAt, startPoint(start)));
  }
  return contours;
}

function distanceToLine(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  if (length < 1e-12) return Math.hypot(point.x - a.x, point.y - a.y);
  return Math.abs((point.x - a.x) * dy - (point.y - a.y) * dx) / Math.sqrt(length);
}

function rdp(points, tolerance) {
  if (points.length < 3) return points.slice();
  let index = 0;
  let farthest = -1;
  for (let i = 1; i < points.length - 1; i++) {
    const distance = distanceToLine(points[i], points[0], points[points.length - 1]);
    if (distance > farthest) {
      farthest = distance;
      index = i;
    }
  }
  if (farthest <= tolerance || index === 0) {
    return [points[0], points[points.length - 1]];
  }
  const left = rdp(points.slice(0, index + 1), tolerance);
  const right = rdp(points.slice(index), tolerance);
  return left.concat(right.slice(1));
}

export function simplifyContour(points, tolerance = 1) {
  if (points.length <= 3) return points.slice();
  let split = 1;
  let farthest = -1;
  for (let i = 1; i < points.length; i++) {
    const distance = Math.hypot(points[i].x - points[0].x, points[i].y - points[0].y);
    if (distance > farthest) {
      farthest = distance;
      split = i;
    }
  }
  const first = points.slice(0, split + 1);
  const second = points.slice(split).concat([points[0]]);
  const a = rdp(first, tolerance);
  const b = rdp(second, tolerance);
  return a.concat(b.slice(1, -1));
}
