// Alpha-mask silhouette tracing for extrusion.
//
// A filled pixel contributes its exposed sides as directed boundary edges.
// Walking those edges gives closed contours in pixel coordinates; a tolerance
// pass removes the staircase so one extrusion does not create hundreds of
// useless side quads.

function pointKey(x, y) {
  return `${x},${y}`;
}

function addEdge(edges, x0, y0, x1, y1) {
  const key = pointKey(x0, y0);
  let list = edges.get(key);
  if (!list) {
    list = [];
    edges.set(key, list);
  }
  list.push({ x: x1, y: y1 });
}

function takeEdge(edges, x, y, previous) {
  const list = edges.get(pointKey(x, y));
  if (!list?.length) return null;
  let index = 0;
  if (list.length > 1 && previous) {
    // At a diagonal touch choose the straightest continuation instead of
    // cutting across the join.
    let best = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const dx = list[i].x - x;
      const dy = list[i].y - y;
      const score = dx * previous[0] + dy * previous[1];
      if (score > best) {
        best = score;
        index = i;
      }
    }
  }
  const next = list[index];
  list.splice(index, 1);
  if (!list.length) edges.delete(pointKey(x, y));
  return next;
}

export function traceAlphaContours(image, { threshold = 8, minArea = 4 } = {}) {
  const { width, height, data } = image;
  const filled = (x, y) => (
    x >= 0 && x < width && y >= 0 && y < height
    && data[(y * width + x) * 4 + 3] > threshold
  );
  const edges = new Map();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) addEdge(edges, x, y, x + 1, y);
      if (!filled(x + 1, y)) addEdge(edges, x + 1, y, x + 1, y + 1);
      if (!filled(x, y + 1)) addEdge(edges, x + 1, y + 1, x, y + 1);
      if (!filled(x - 1, y)) addEdge(edges, x, y + 1, x, y);
    }
  }

  const contours = [];
  while (edges.size) {
    const [startKey, list] = edges.entries().next().value;
    const [sx, sy] = startKey.split(',').map(Number);
    const first = list[0];
    takeEdge(edges, sx, sy);
    const points = [{ x: sx, y: sy }];
    let current = first;
    let previous = [first.x - sx, first.y - sy];
    points.push({ x: current.x, y: current.y });
    let guard = width * height * 4;
    while (guard-- > 0) {
      if (current.x === sx && current.y === sy) break;
      const next = takeEdge(edges, current.x, current.y, previous);
      if (!next) break;
      previous = [next.x - current.x, next.y - current.y];
      current = next;
      points.push({ x: current.x, y: current.y });
    }
    if (points.length < 4) continue;
    if (points[points.length - 1].x === points[0].x
      && points[points.length - 1].y === points[0].y) {
      points.pop();
    }
    if (points.length < 3) continue;
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      area += a.x * b.y - b.x * a.y;
    }
    if (Math.abs(area) / 2 < minArea) continue;
    contours.push({ points, area: area / 2 });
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
