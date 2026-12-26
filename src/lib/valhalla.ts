import { simplify } from "@/lib/geo";
import { joinNames, type DrivePath } from "@/lib/osrm";

type Coord = [number, number];

interface Maneuver {
  /** Miles. */
  length: number;
  street_names?: string[];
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

function toPath(trip: Trip): DrivePath {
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
  const main = new Set(
    [...byName]
      .filter(([, d]) => d >= trip.summary.length * 0.08)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([n]) => n)
  );
  return {
    coords: simplify(trip.legs.flatMap((l) => decode(l.shape)), 12),
    miles: trip.summary.length,
    minutes: Math.max(3, Math.round(trip.summary.time / 60)),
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
  const query = JSON.stringify({
    locations: [from, to].map(([lon, lat]) => ({ lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) })),
    costing: "auto",
    costing_options: { auto: { use_highways: highways } },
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
    if (!r.ok) return [];
    const json = (await r.json()) as { trip?: Trip; alternates?: Array<{ trip: Trip }> };
    const trips = [json.trip, ...(json.alternates ?? []).map((a) => a.trip)];
    const paths = trips.flatMap((t) => (t ? [toPath(t)] : []));
    if (paths.length) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(query, { at: Date.now(), paths });
    }
    return paths;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
