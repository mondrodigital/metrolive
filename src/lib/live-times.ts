import { cumulative } from "@/lib/geo";

type Coord = [number, number];

/** Seconds to drive one section of a path. */
export interface TimedSection {
  /** Meters along the path where the section starts and ends. */
  from: number;
  to: number;
  /** In traffic right now. */
  now: number;
  /** With the road clear. */
  clear: number;
}

/** The provider's default limit is five questions a second, and there's a free monthly allowance to protect. */
export const MAX_TIMED = 5;
const FRESH_MS = 5 * 60_000;
const CACHE_MAX = 200;
/** After a refusal (over the allowance, or a bad key), stop asking for a while. */
const REST_MS = 5 * 60_000;

const cache = new Map<string, { at: number; sections: TimedSection[] | null }>();
let restUntil = 0;

interface Leg {
  summary?: { lengthInMeters?: number; travelTimeInSeconds?: number; noTrafficTravelTimeInSeconds?: number };
}

/** The path with a point added at each break, and where those points landed. */
function withBreaks(path: Coord[], breaks: number[]): { coords: Coord[]; at: number[]; meters: number } {
  const cum = cumulative(path);
  const coords: Coord[] = [path[0]];
  const at: number[] = [];
  let next = 0;
  for (let i = 1; i < path.length; i++) {
    while (next < breaks.length && breaks[next] <= cum[i]) {
      const span = cum[i] - cum[i - 1];
      const t = span ? (breaks[next] - cum[i - 1]) / span : 0;
      const [a, b] = [path[i - 1], path[i]];
      coords.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      at.push(coords.length - 1);
      next++;
    }
    coords.push(path[i]);
  }
  return { coords, at, meters: cum[cum.length - 1] };
}

/**
 * How long a path takes right now, in sections split at `breaks` (meters along it). Null when live
 * traffic isn't available, so the caller can fall back to its own estimate.
 */
export async function timePath(path: Coord[], breaks: number[]): Promise<TimedSection[] | null> {
  const key = process.env.TOMTOM_API_KEY;
  if (!key || path.length < 2 || Date.now() < restUntil) return null;

  const total = cumulative(path).at(-1)!;
  // Sections too short to time would only add noise
  const cuts: number[] = [];
  for (const b of [...breaks].sort((a, b) => a - b)) {
    if (b > 200 && b < total - 200 && b - (cuts.at(-1) ?? 0) > 200) cuts.push(b);
  }
  const { coords, at, meters } = withBreaks(path, cuts);
  const body = JSON.stringify({
    supportingPoints: coords.map(([lon, lat]) => ({ latitude: Number(lat.toFixed(6)), longitude: Number(lon.toFixed(6)) })),
    ...(at.length
      ? { pointWaypoints: at.map((i) => ({ waypointSourceType: "USER_DEFINED", supportingPointIndex: i })) }
      : {}),
  });
  const hit = cache.get(body);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.sections;

  // Answers that can't be used are remembered too, so they don't spend the allowance again
  const keep = (sections: TimedSection[] | null) => {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(body, { at: Date.now(), sections });
    return sections;
  };

  const spot = ([lon, lat]: Coord) => `${lat.toFixed(6)},${lon.toFixed(6)}`;
  const params = new URLSearchParams({
    key,
    traffic: "true",
    travelMode: "car",
    computeTravelTimeFor: "all",
    routeRepresentation: "summaryOnly",
  });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch(
      `https://api.tomtom.com/routing/1/calculateRoute/${spot(path[0])}:${spot(path[path.length - 1])}/json?${params}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: ctrl.signal, cache: "no-store" }
    );
    if (!r.ok) {
      if (r.status === 401 || r.status === 403 || r.status === 429) restUntil = Date.now() + REST_MS;
      // The address holds the key, so only the status is logged
      console.warn(`live traffic: ${r.status} ${(await r.text()).slice(0, 200).replaceAll(key, "[key]")}`);
      return r.status < 500 ? keep(null) : null;
    }
    const data = (await r.json()) as { routes?: Array<{ legs?: Leg[] }> };
    const legs = data.routes?.[0]?.legs ?? [];
    const edges = [0, ...cuts, meters];
    if (legs.length !== edges.length - 1) {
      console.warn(`live traffic: ${legs.length} sections for ${edges.length - 1}`);
      return keep(null);
    }
    const driven = legs.reduce((sum, l) => sum + (l.summary?.lengthInMeters ?? 0), 0);
    // A very different length means it timed some other road
    if (Math.abs(driven / meters - 1) > 0.15) {
      console.warn(`live traffic: ${Math.round(driven)} m for a ${Math.round(meters)} m path`);
      return keep(null);
    }
    const sections = legs.map((l, i): TimedSection => {
      const now = l.summary?.travelTimeInSeconds ?? NaN;
      return { from: edges[i], to: edges[i + 1], now, clear: Math.min(now, l.summary?.noTrafficTravelTimeInSeconds ?? now) };
    });
    return keep(sections.some((s) => !Number.isFinite(s.now)) ? null : sections);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
