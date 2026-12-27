import { simplify } from "@/lib/geo";

type Coord = [number, number];

/** A stretch driven in real Express Lanes, from the ramp on to the ramp off. */
export interface ExpressStretch {
  /** I-395 and I-95 are one set of lanes. */
  road: "I-66" | "I-495" | "I-95";
  from: Coord;
  to: Coord;
  miles: number;
  /** Street and sign names where the driver gets on and off. */
  onNames: string[];
  offNames: string[];
  coords: Coord[];
}

export interface DrivePath {
  coords: Coord[];
  miles: number;
  /** Minutes with no traffic. */
  minutes: number;
  /** Main roads in driving order, such as "I-66 and VA-28". */
  via: string;
  /** Meters driven on each numbered road, such as "I-66". */
  roads: Record<string, number>;
  /** A toll road on the path that Bestlane has no price for. */
  unpricedToll: string | null;
  /** Minutes before rounding, when the service gives them. */
  exactMinutes?: number;
  /** Set only when the path uses the real Express Lanes and their ramps. */
  express?: ExpressStretch[];
}

interface OsrmStep {
  distance: number;
  ref?: string;
  name?: string;
}
interface OsrmRoute {
  distance: number;
  duration: number;
  geometry?: { coordinates?: Coord[] };
  legs?: Array<{ steps?: OsrmStep[] }>;
}

const BASE = "https://router.project-osrm.org/route/v1/driving/";
const CACHE_MS = 6 * 3_600_000;
const CACHE_MAX = 300;
// Road paths rarely change, so keep them and spare the shared routing service
const cache = new Map<string, { at: number; paths: DrivePath[] }>();

/** "I 66 EXPR;US 50" becomes ["I-66", "US-50"]. */
const roadNumbers = (step: OsrmStep) =>
  [...(step.ref ?? "").matchAll(/\b(I|US|VA|MD|DC)[ -](\d+)/g)].map((m) => `${m[1]}-${m[2]}`);

/** The one name to show for a step. Null for small local roads. */
function roadName(step: OsrmStep): string | null {
  const [first] = roadNumbers(step);
  if (first) return first;
  return /Parkway|Access Road|Toll Road|Greenway|Beltway/.test(step.name ?? "") ? step.name! : null;
}

/** ["I-66", "VA-28"] becomes "I-66 and VA-28". */
export function joinNames(names: string[]): string {
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : names[0] ?? "Local roads";
}

function describe(route: OsrmRoute): Pick<DrivePath, "via" | "roads" | "unpricedToll"> {
  const roads: Record<string, number> = {};
  const meters = new Map<string, number>();
  let toll: string | null = null;
  let tollMeters = 0;
  for (const leg of route.legs ?? []) {
    for (const step of leg.steps ?? []) {
      if (/Dulles Toll Road|Dulles Greenway/.test(step.name ?? "")) {
        toll = step.name!;
        tollMeters += step.distance;
      }
      for (const n of roadNumbers(step)) roads[n] = (roads[n] ?? 0) + step.distance;
      const name = roadName(step);
      if (name) meters.set(name, (meters.get(name) ?? 0) + step.distance);
    }
  }
  const main = new Set(
    [...meters]
      .filter(([, d]) => d >= Math.max(1500, route.distance * 0.12))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([n]) => n)
  );
  // Map keeps first-seen order, which is the order they are driven
  const names = [...meters.keys()].filter((n) => main.has(n));
  const via = joinNames(names);
  return { via, roads, unpricedToll: tollMeters > 1500 ? toll : null };
}

/**
 * Driving paths between two points. With `through`, the path passes that point heading
 * the given way, so it joins the right side of a divided highway.
 */
export async function drivePaths(
  from: Coord,
  to: Coord,
  through?: { point: Coord; bearing?: number }
): Promise<DrivePath[]> {
  const pts = through ? [from, through.point, to] : [from, to];
  const params = new URLSearchParams({ geometries: "geojson", overview: "full", steps: "true" });
  if (through) {
    params.set("continue_straight", "true");
    if (through.bearing !== undefined) params.set("bearings", `;${Math.round(through.bearing)},45;`);
  } else {
    params.set("alternatives", "3");
  }
  const url = `${BASE}${pts.map((p) => p.map((n) => n.toFixed(5)).join(",")).join(";")}?${params}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.paths;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": "Bestlane/1.0" },
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (!r.ok) return [];
    const json = (await r.json()) as { routes?: OsrmRoute[] };
    const paths = (json.routes ?? []).flatMap((rt) => {
      const coords = rt.geometry?.coordinates;
      if (!coords || coords.length < 2) return [];
      return [
        {
          coords: simplify(coords, 12),
          miles: rt.distance / 1609.344,
          minutes: Math.max(3, Math.round(rt.duration / 60)),
          ...describe(rt),
        },
      ];
    });
    if (paths.length) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(url, { at: Date.now(), paths });
    }
    return paths;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
