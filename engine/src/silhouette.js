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

function componentPixels(width, height, matches, start) {
  const pixels = [];
  const queue = [start];
  const seen = new Set([`${start.x},${start.y}`]);
  for (let head = 0; head < queue.length; head++) {
    const point = queue[head];
    pixels.push(point);
    for (const [dx, dy] of DIRECTIONS) {
      const x = point.x + dx;
      const y = point.y + dy;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const key = `${x},${y}`;
      if (seen.has(key) || !matches(x, y)) continue;
      seen.add(key);
      queue.push({ x, y });
    }
  }
  return { pixels, seen };
}

export function traceAlphaContours(image, { threshold = 8, minArea = 4 } = {}) {
  const { width, height, data } = image;
  const filled = (x, y) => (
    x >= 0 && x < width && y >= 0 && y < height
    && data[(y * width + x) * 4 + 3] > threshold
  );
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

  // Outer boundary of every 8-connected foreground component.
  const visited = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (visited[index] || !filled(x, y)) continue;
      const component = componentPixels(width, height, filled, { x, y });
      for (const point of component.pixels) visited[point.y * width + point.x] = 1;
      let start = component.pixels[0];
      for (const point of component.pixels) {
        if (point.y < start.y || (point.y === start.y && point.x < start.x)) start = point;
      }
      addContour(traceBoundary(width, height, filled, start));
    }
  }

  // Holes are background components that never reach the image border. Their
  // boundaries also need side walls, or the extrusion is visibly open through
  // every eye socket and enclosed cut-out.
  const backgroundSeen = new Uint8Array(width * height);
  const empty = (x, y) => !filled(x, y);
  const borderStarts = [];
  for (let x = 0; x < width; x++) {
    borderStarts.push({ x, y: 0 }, { x, y: height - 1 });
  }
  for (let y = 0; y < height; y++) {
    borderStarts.push({ x: 0, y }, { x: width - 1, y });
  }
  for (const start of borderStarts) {
    const index = start.y * width + start.x;
    if (backgroundSeen[index] || filled(start.x, start.y)) continue;
    const component = componentPixels(width, height, empty, start);
    for (const point of component.pixels) backgroundSeen[point.y * width + point.x] = 1;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (backgroundSeen[index] || filled(x, y)) continue;
      const component = componentPixels(width, height, empty, { x, y });
      for (const point of component.pixels) backgroundSeen[point.y * width + point.x] = 1;
      let start = component.pixels[0];
      for (const point of component.pixels) {
        if (point.y < start.y || (point.y === start.y && point.x < start.x)) start = point;
      }
      addContour(traceBoundary(width, height, empty, start));
    }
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
