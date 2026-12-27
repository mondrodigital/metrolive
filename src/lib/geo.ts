export function haversine(
  a: [number, number] | number[],
  b: [number, number] | number[],
): number {
  const lon1 = a[0];
  const lat1 = a[1];
  const lon2 = b[0];
  const lat2 = b[1];
  const r = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dphi = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const h =
    Math.sin(dphi / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a: [number, number], b: [number, number]): number {
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const dl = ((b[0] - a[0]) * Math.PI) / 180;
  const y = Math.sin(dl) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export interface PathSample {
  lon: number;
  lat: number;
  bearing: number;
}

export function samplePath(
  path: [number, number][],
  cum: number[],
  dist: number,
): PathSample {
  const total = cum[cum.length - 1] || 0;
  const d = Math.max(0, Math.min(total, dist));
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < d) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const span = cum[i] - cum[i - 1] || 1;
  const t = (d - cum[i - 1]) / span;
  const a = path[i - 1];
  const b = path[i];
  return {
    lon: a[0] + (b[0] - a[0]) * t,
    lat: a[1] + (b[1] - a[1]) * t,
    bearing: bearing(a, b),
  };
}

export function cumulative(path: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < path.length; i++) {
    out.push(out[i - 1] + haversine(path[i - 1], path[i]));
  }
  return out;
}

export function nearestDistOnPath(
  path: [number, number][],
  cum: number[],
  lon: number,
  lat: number,
): { dist: number; meters: number } {
  let best = 0;
  let bestD = Infinity;
  // Coarse scan is enough: paths are densified to ~28 m.
  for (let i = 0; i < path.length; i++) {
    const d = haversine([lon, lat], path[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return { dist: cum[best], meters: bestD };
}

export function formatDistance(meters: number): string {
  const feet = meters * 3.28084;
  if (feet < 1000) return `${Math.max(10, Math.round(feet / 10) * 10)} ft`;
  const miles = meters / 1609.344;
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
}

export function easternNow(): Date {
  return new Date(
    new Date().toLocaleString("en-US", { timeZone: "America/New_York" }),
  );
}

export function formatEasternClock(date = new Date()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/**
 * The WMATA shapes contain short out-and-back spikes (the track jumps ~10-40 m sideways and
 * comes straight back). A car sampled on a spike sits off the drawn track and can be rotated
 * sideways across it. Remove those spikes while keeping the point count, so station marks and
 * path indexes stay valid. Each spike and its shoulders are replaced by points interpolated
 * along the chord between the clean points on either side.
 */
export function despikePath(path: [number, number][]): [number, number][] {
  const lat0 = path.length ? path[Math.floor(path.length / 2)][1] : 38.9;
  const mx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const my = 110540;
  const pts = path.map((p) => [p[0] * mx, p[1] * my]);
  const n = pts.length;
  const cosAt = (i: number) => {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const v1x = b[0] - a[0];
    const v1y = b[1] - a[1];
    const v2x = c[0] - b[0];
    const v2y = c[1] - b[1];
    const n1 = Math.hypot(v1x, v1y);
    const n2 = Math.hypot(v2x, v2y);
    if (n1 < 0.5 || n2 < 0.5) return -1;
    return (v1x * v2x + v1y * v2y) / (n1 * n2);
  };
  for (let iter = 0; iter < 6; iter++) {
    const bad = new Array<boolean>(n).fill(false);
    let any = false;
    for (let i = 1; i < n - 1; i++) {
      if (cosAt(i) < -0.25) {
        bad[i] = true;
        any = true;
      }
    }
    if (!any) break;
    // Include the shoulders: spike entry/exit points turn sharply but not always backwards.
    const wide = bad.slice();
    for (let i = 1; i < n - 1; i++) {
      if (bad[i]) {
        if (i - 1 > 0) wide[i - 1] = true;
        if (i + 1 < n - 1) wide[i + 1] = true;
      }
    }
    let i = 1;
    while (i < n - 1) {
      if (!wide[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j < n - 1 && wide[j]) j++;
      const a = pts[i - 1];
      const b = pts[j];
      for (let k = i; k < j; k++) {
        const t = (k - (i - 1)) / (j - (i - 1));
        pts[k] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      }
      i = j;
    }
  }
  return pts.map((p) => [p[0] / mx, p[1] / my] as [number, number]);
}

type Coord = [number, number];

/** Points per block when searching a path. */
const BLOCK = 24;

/** A path in flat meters, with a box around each block so far-off ones can be skipped. */
interface FlatPath {
  kx: number;
  x: Float64Array;
  y: Float64Array;
  /** minX, minY, maxX, maxY for each block. */
  boxes: Float64Array;
}

const KY = 110_540;
// Paths are never changed once made, so their flat form can be kept
const flats = new WeakMap<Coord[], FlatPath>();

function flat(path: Coord[]): FlatPath {
  const hit = flats.get(path);
  if (hit) return hit;
  const n = path.length;
  const kx = 111_320 * Math.cos(((path[n >> 1]?.[1] ?? 38.9) * Math.PI) / 180);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = path[i][0] * kx;
    y[i] = path[i][1] * KY;
  }
  const blocks = Math.ceil(n / BLOCK);
  const boxes = new Float64Array(blocks * 4);
  for (let k = 0; k < blocks; k++) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    // One point over, so the segment joining two blocks belongs to the first
    for (let i = k * BLOCK; i <= Math.min(n - 1, (k + 1) * BLOCK); i++) {
      if (x[i] < x0) x0 = x[i];
      if (x[i] > x1) x1 = x[i];
      if (y[i] < y0) y0 = y[i];
      if (y[i] > y1) y1 = y[i];
    }
    boxes.set([x0, y0, x1, y1], k * 4);
  }
  const f = { kx, x, y, boxes };
  flats.set(path, f);
  return f;
}

function boxGap2(boxes: Float64Array, k: number, px: number, py: number): number {
  const dx = Math.max(boxes[k * 4] - px, 0, px - boxes[k * 4 + 2]);
  const dy = Math.max(boxes[k * 4 + 1] - py, 0, py - boxes[k * 4 + 3]);
  return dx * dx + dy * dy;
}

function segmentGap2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  const ex = ax + t * dx - px;
  const ey = ay + t * dy - py;
  return ex * ex + ey * ey;
}

/** Meters from a point to a polyline, measured to its segments, so sparse lines work too. */
export function metersToPath(p: Coord, path: Coord[]): number {
  const { kx, x, y, boxes } = flat(path);
  const px = p[0] * kx;
  const py = p[1] * KY;
  let best = Infinity;
  for (let k = 0; k * 4 < boxes.length; k++) {
    if (boxGap2(boxes, k, px, py) >= best) continue;
    for (let i = k * BLOCK + 1; i <= Math.min(x.length - 1, (k + 1) * BLOCK); i++) {
      const d = segmentGap2(px, py, x[i - 1], y[i - 1], x[i], y[i]);
      if (d < best) best = d;
    }
  }
  return Math.sqrt(best);
}

/** The path point closest to `p`, and how many meters away it is. */
export function nearestPoint(p: Coord, path: Coord[]): { index: number; meters: number } {
  const { kx, x, y, boxes } = flat(path);
  const px = p[0] * kx;
  const py = p[1] * KY;
  let best = Infinity;
  let index = 0;
  for (let k = 0; k * 4 < boxes.length; k++) {
    if (boxGap2(boxes, k, px, py) >= best) continue;
    for (let i = k * BLOCK; i < Math.min(x.length, (k + 1) * BLOCK); i++) {
      const d = (x[i] - px) ** 2 + (y[i] - py) ** 2;
      if (d < best) {
        best = d;
        index = i;
      }
    }
  }
  return { index, meters: Math.sqrt(best) };
}

/** Points every `step` meters along a path, both ends included. */
export function resample(path: Coord[], step: number): Coord[] {
  const out: Coord[] = [path[0]];
  let need = step;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const len = haversine(a, b);
    let at = need;
    while (at < len) {
      const t = at / len;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      at += step;
    }
    need = at - len;
  }
  out.push(path[path.length - 1]);
  return out;
}

/** Drops points that sit within `tolerance` meters of the simplified line. */
export function simplify(path: Coord[], tolerance: number): Coord[] {
  const { x, y } = flat(path);
  const keep = new Uint8Array(path.length);
  keep[0] = keep[path.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, path.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let far = -1;
    let max = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = Math.sqrt(segmentGap2(x[i], y[i], x[a], y[a], x[b], y[b]));
      if (d > max) {
        max = d;
        far = i;
      }
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return path.filter((_, i) => keep[i]);
}
