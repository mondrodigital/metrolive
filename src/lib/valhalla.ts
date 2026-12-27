import { simplify } from "@/lib/geo";
import { joinNames, type DrivePath, type ExpressStretch } from "@/lib/osrm";

type Coord = [number, number];

interface Maneuver {
  /** Miles. */
  length: number;
  street_names?: string[];
  begin_shape_index: number;
  end_shape_index: number;
  toll?: boolean;
  sign?: Record<string, Array<{ text: string }>>;
}
interface Trip {
  legs: Array<{ shape: string; maneuvers: Maneuver[] }>;
  summary: { length: number; time: number };
}

const URL_BASE = "https://valhalla1.openstreetmap.de/route?json=";
const CACHE_MS = 6 * 3_600_000;
const CACHE_MAX = 300;
// This is a shared public service, so ask rarely and remember the answers
const cache = new Map<string, { at: number; paths: DrivePath[] }>();

function decode(shape: string): Coord[] {
  const out: Coord[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let shift = 0;
    let value = 0;
    let byte: number;
    do {
      byte = shape.charCodeAt(i++) - 63;
      value |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < shape.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e6, lat / 1e6]);
  }
  return out;
}

/** "I 66 West" becomes "I-66". */
function numbered(name: string): string | null {
  const m = name.match(/^(I|US|VA|MD|DC) (\d+)/);
  if (m) return `${m[1]}-${m[2]}`;
  // Fairfax signs US-29 and US-50 as plain routes
  const route = name.match(/^Route (29|50|1)$/);
  return route ? `US-${route[1]}` : null;
}

const signNames = (m: Maneuver | undefined) => [
  ...(m?.street_names ?? []),
  ...Object.values(m?.sign ?? {}).flatMap((s) => s.map((t) => t.text)),
];

/** The Express Lanes a tolled step runs in. "ramp" when it only leads on or off them. */
function expressRoad(m: Maneuver): ExpressStretch["road"] | "ramp" | null {
  if (!m.toll) return null;
  const names = (m.street_names ?? []).join(" ");
  if (/Dulles|VA 267/.test(names)) return null;
  if (!/EXPR|Express/.test(names)) return "ramp";
  if (/\b66\b/.test(names)) return "I-66";
  return /\b495\b/.test(names) ? "I-495" : "I-95";
}

function expressStretches(trip: Trip): ExpressStretch[] {
  const out: ExpressStretch[] = [];
  for (const leg of trip.legs) {
    const shape = decode(leg.shape);
    const steps = leg.maneuvers;
    let open: { road: ExpressStretch["road"]; first: number; lanes: number } | null = null;
    let ramp = -1;
    const close = (next: number) => {
      if (!open) return;
      // The lanes end where the exit ramp starts, but the ramp's signs say which exit it is
      const a = steps[open.first].begin_shape_index;
      const b = steps[open.lanes].end_shape_index;
      out.push({
        road: open.road,
        from: shape[a],
        to: shape[b],
        miles: steps.slice(open.first, open.lanes + 1).reduce((sum, m) => sum + m.length, 0),
        onNames: [...(steps[open.first - 1]?.street_names ?? []), ...signNames(steps[open.first])],
        offNames: steps.slice(open.lanes + 1, next + 1).flatMap(signNames),
        coords: shape.slice(a, b + 1),
      });
      open = null;
    };
    steps.forEach((m, i) => {
      const road = expressRoad(m);
      if (road === "ramp") {
        if (!open && ramp < 0) ramp = i;
        return;
      }
      if (road && open?.road === road) {
        open.lanes = i;
      } else {
        close(i);
        if (road) open = { road, first: ramp >= 0 ? ramp : i, lanes: i };
      }
      ramp = -1;
    });
    close(steps.length - 1);
  }
  return out;
}

function toPath(trip: Trip): DrivePath {
  const express = expressStretches(trip);
  const roads: Record<string, number> = {};
  const byName = new Map<string, number>();
  let toll: string | null = null;
  let tollMiles = 0;
  for (const m of trip.legs.flatMap((l) => l.maneuvers)) {
    const names = m.street_names ?? [];
    const tollRoad = names.find((n) => /Dulles Toll Road|Dulles Greenway/.test(n));
    if (tollRoad) {
      toll = tollRoad;
      tollMiles += m.length;
    }
    const nums = [...new Set(names.map(numbered).filter((n) => n !== null))];
    for (const n of nums) roads[n] = (roads[n] ?? 0) + m.length * 1609.344;
    const label =
      nums[0] ?? names.find((n) => !/^SR \d+$/.test(n)) ?? names[0]?.replace(/^SR /, "Route ");
    if (label) byName.set(label, (byName.get(label) ?? 0) + m.length);
  }
  // With the Express Lanes doing the work, the streets at either end aren't the story
  const numberedOnly = express.length > 0 && [...byName.keys()].some((n) => /^(I|US|VA)-/.test(n));
  const main = new Set(
    [...byName]
      .filter(([n]) => !numberedOnly || /^(I|US|VA)-/.test(n))
      .filter(([, d]) => d >= trip.summary.length * 0.08)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([n]) => n)
  );
  return {
    coords: simplify(trip.legs.flatMap((l) => decode(l.shape)), 12),
    miles: trip.summary.length,
    minutes: Math.max(3, Math.round(trip.summary.time / 60)),
    exactMinutes: trip.summary.time / 60,
    ...(express.length ? { express } : {}),
    via: joinNames([...byName.keys()].filter((n) => main.has(n))),
    roads,
    unpricedToll: tollMiles > 0.9 ? toll : null,
  };
}

/**
 * Up to three paths, from back roads only (highways 0) to a mix (around 0.4) to
 * highways whenever they help (1). An empty list means the service didn't answer.
 */
export async function mixedPaths(from: Coord, to: Coord, highways: number): Promise<DrivePath[]> {
  return (await ask(from, to, { use_highways: highways })) ?? [];
}

/**
 * Up to three paths that use the Express Lanes from their own entrances. `avoid` holds points on
 * the regular lanes of the same roads: ruling those out leaves the Express Lanes, or another road.
 * Null means the service didn't answer.
 */
export async function expressPaths(from: Coord, to: Coord, avoid: Coord[]): Promise<DrivePath[] | null> {
  const paths = await ask(from, to, { use_highways: 1, use_tolls: 1, include_hot: true }, avoid);
  return paths && paths.filter((p) => p.express);
}

async function ask(
  from: Coord,
  to: Coord,
  auto: Record<string, number | boolean>,
  avoid: Coord[] = []
): Promise<DrivePath[] | null> {
  const query = JSON.stringify({
    locations: [from, to].map(([lon, lat]) => ({ lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) })),
    costing: "auto",
    costing_options: { auto },
    ...(avoid.length ? { exclude_locations: avoid.map(([lon, lat]) => ({ lat, lon })) } : {}),
    units: "miles",
    alternates: 2,
  });
  const hit = cache.get(query);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.paths;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await fetch(URL_BASE + encodeURIComponent(query), {
      headers: { "User-Agent": "Bestlane/1.0" },
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (!r.ok) return null;
    const json = (await r.json()) as { trip?: Trip; alternates?: Array<{ trip: Trip }> };
    const trips = [json.trip, ...(json.alternates ?? []).map((a) => a.trip)];
    const paths = trips.flatMap((t) => (t ? [toPath(t)] : []));
    if (paths.length) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(query, { at: Date.now(), paths });
    }
    return paths;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
