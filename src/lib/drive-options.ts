import { bearing, cumulative, haversine, metersToPath, nearestDistOnPath, resample, samplePath } from "@/lib/geo";
import { drivePaths, type DrivePath } from "@/lib/osrm";
import {
  CORRIDOR_GEOMETRY,
  GANTRIES_66_OUT,
  OD_395_PAIRS,
  OD_495_PAIRS,
  OD_95_PAIRS,
  price66Out,
  type CorridorId,
  type Od495Pair,
} from "@/lib/toll-corridors";
import type { CorridorStatus, TollsPayload } from "@/lib/tolls-service";
import type { TrafficIncident } from "@/lib/traffic-service";

type Coord = [number, number];
type Raw = NonNullable<TollsPayload["raw"]>;
type Direction = "EB" | "WB" | "NB" | "SB";

export interface MatchedCorridorToll {
  corridorId: CorridorId;
  corridorName: string;
  direction: Direction;
  entryLabel: string;
  exitLabel: string;
  price: number | null;
  status: CorridorStatus;
}

/** One way to drive the trip, with what it costs in the Express Lanes and in the free lanes. */
export interface DriveOption {
  path: DrivePath;
  segments: MatchedCorridorToll[];
  /** At least one stretch of open Express Lanes. */
  hasExpress: boolean;
  /** Null when a price on the way is missing. */
  toll: number | null;
  expressMin: number;
  freeMin: number;
  delayMin: number;
  /** Every lane of this path charges right now, so there is no free way to drive it. */
  noFreeLanes: boolean;
  incidents: TrafficIncident[];
}

export interface DriveComparison {
  /** Null when no sensible path has open Express Lanes. */
  express: DriveOption | null;
  /** Why there is no Express option, when the reason is worth knowing. */
  expressNote: string | null;
  free: DriveOption;
  otherFree: DriveOption[];
}

interface Corridor {
  id: CorridorId;
  name: string;
  road: string;
  /** Travel direction when following the stored line, and against it. */
  dirs: [Direction, Direction];
  /** How far the stored line can sit from the real road, in meters. */
  tolerance: number;
  line: Coord[];
  cum: number[];
}

const corridor = (
  id: CorridorId,
  name: string,
  road: string,
  dirs: [Direction, Direction],
  tolerance: number
): Corridor => {
  const line = resample(CORRIDOR_GEOMETRY[id], 100);
  return { id, name, road, dirs, tolerance, line, cum: cumulative(line) };
};

const CORRIDORS: Corridor[] = [
  corridor("i66-outside", "I-66 Outside", "I-66", ["EB", "WB"], 250),
  corridor("i66-inside", "I-66 Inside", "I-66", ["EB", "WB"], 250),
  corridor("i495", "I-495 Express", "I-495", ["NB", "SB"], 300),
  corridor("i395", "I-395 Express", "I-395", ["NB", "SB"], 450),
  corridor("i95", "I-95 Express", "I-95", ["SB", "NB"], 450),
];

const MIN_RUN_M = 2200;
const STEP_M = 150;
const MILE = 1609.344;

const OD_PAIRS: Partial<Record<CorridorId, Od495Pair[]>> = {
  i495: OD_495_PAIRS,
  i395: OD_395_PAIRS,
  i95: OD_95_PAIRS,
};

interface Run {
  corridor: Corridor;
  dir: Direction;
  entry: Coord;
  exit: Coord;
  miles: number;
}

const near = (c: Corridor, p: Coord) => nearestDistOnPath(c.line, c.cum, p[0], p[1]);

/** The stretch of a path that runs along a toll corridor, if it is long enough to matter. */
function findRun(path: DrivePath, points: Coord[], c: Corridor): Run | null {
  if ((path.roads[c.road] ?? 0) < MIN_RUN_M * 0.7) return null;
  let best: [number, number] | null = null;
  let start = -1;
  let last = -1;
  for (let i = 0; i < points.length; i++) {
    if (near(c, points[i]).meters > c.tolerance) continue;
    // A short gap is an interchange, not a different road
    if (start < 0 || i - last > 5) start = i;
    last = i;
    if (!best || last - start > best[1] - best[0]) best = [start, last];
  }
  if (!best) return null;
  const entry = points[best[0]];
  const exit = points[best[1]];
  const along = near(c, exit).dist - near(c, entry).dist;
  if (Math.abs(along) < MIN_RUN_M) return null;
  return { corridor: c, dir: c.dirs[along > 0 ? 0 : 1], entry, exit, miles: Math.abs(along) / MILE };
}

const cleanLabel = (s: string) =>
  s
    .replace("Interstate 66", "I-66")
    .replace("Route 7 (Leesburg Pike)", "Rt 7 / Tysons")
    .replace(/495 Express Lanes (Start|End)\//, "")
    .replace("I-395 Near ", "")
    .replace("I-495 EB / ", "")
    .replace("Near Pentagon/", "Pentagon / ");

const EXITS_66_OUT: Array<{ dir: Direction; lon: number; label: string }> = [
  { dir: "EB", lon: -77.441, label: "Rt 28" },
  { dir: "EB", lon: -77.405, label: "Fairfax County Pkwy" },
  { dir: "EB", lon: -77.38, label: "Monument Dr" },
  { dir: "EB", lon: -77.3055, label: "Rt 123" },
  { dir: "EB", lon: -77.269, label: "Vaden Dr" },
  { dir: "EB", lon: -77.2245, label: "I-495" },
  { dir: "WB", lon: -77.3055, label: "Rt 123" },
  { dir: "WB", lon: -77.36, label: "US-50" },
  { dir: "WB", lon: -77.38, label: "Monument Dr" },
  { dir: "WB", lon: -77.4015, label: "Stringfellow" },
  { dir: "WB", lon: -77.441, label: "Rt 28" },
  { dir: "WB", lon: -77.515, label: "Sudley Rd" },
  { dir: "WB", lon: -77.575, label: "Univ Blvd" },
  { dir: "WB", lon: -77.614, label: "Gainesville" },
];

function closest<T>(items: T[], distance: (t: T) => number): T {
  return items.reduce((a, b) => (distance(b) < distance(a) ? b : a));
}

function priceRun(run: Run, path: DrivePath, raw: Raw): MatchedCorridorToll | null {
  const { corridor: c, dir, entry, exit } = run;
  const base = { corridorId: c.id, corridorName: c.name, direction: dir };

  if (c.id === "i66-outside") {
    const gate = closest(
      GANTRIES_66_OUT.filter((g) => g.dir === dir[0] && g.id !== 425),
      (g) => haversine(entry, [g.lon, g.lat])
    );
    const out = closest(
      EXITS_66_OUT.filter((e) => e.dir === dir),
      (e) => Math.abs(e.lon - exit[0])
    );
    const price = price66Out(gate.id, out.lon, raw.i66OutByGantry);
    return {
      ...base,
      entryLabel: gate.shortLabel.replace(" Entry", ""),
      exitLabel: out.label,
      price,
      status: price === null ? "unavailable" : "tolling",
    };
  }

  if (c.id === "i66-inside") {
    const eb = dir === "EB";
    if (raw.i66InActiveDir !== dir) {
      return {
        ...base,
        entryLabel: eb ? "I-495" : "Washington DC",
        exitLabel: eb ? "Washington DC" : "I-495",
        price: 0,
        status: "free-off-peak",
      };
    }
    const lon = exit[0];
    const [key, exitLabel] = eb
      ? lon < -77.17
        ? ["EB-1-4", "Rt 7"]
        : lon < -77.1
        ? ["EB-1-12", "Ballston"]
        : lon < -77.065
        ? ["EB-1-14", "Rosslyn"]
        : ["EB-1-16", "Washington DC"]
      : lon > -77.14
      ? ["WB-16-12", "Ballston"]
      : lon > -77.18
      ? ["WB-16-11", "Washington Blvd"]
      : ["WB-16-4", "Rt 7 / I-495"];
    const price = raw.i66InRates[key] ?? null;
    return {
      ...base,
      entryLabel: eb ? "I-495" : "Washington DC",
      exitLabel,
      price,
      status: price === null ? "unavailable" : "tolling",
    };
  }

  // A ramp the drive never passes is a poor match even when it is the closest one
  const offPath = new Map<string, number>();
  const ramp = (at: Coord, target: Coord) => {
    const key = at.join();
    if (!offPath.has(key)) offPath.set(key, metersToPath(at, path.coords) > 800 ? 3500 : 0);
    return haversine(at, target) + offPath.get(key)!;
  };
  const miss = (p: Od495Pair) =>
    ramp([p.entryLng, p.entryLat], entry) + ramp([p.exitLng, p.exitLat], exit);
  const pair = closest(OD_PAIRS[c.id]!.filter((p) => p.dir === dir[0]), miss);
  // The drive uses this road, but not between places where the Express Lanes let you on and off
  if (miss(pair) > 8000) return null;
  const hit = raw.i495ByOd[pair.ods[0]];
  const closed = hit?.status === "closed" || !directionOpen(c, dir, raw);
  return {
    ...base,
    entryLabel: cleanLabel(pair.entryLabel),
    exitLabel: cleanLabel(pair.exitLabel),
    price: closed || !hit ? null : hit.price,
    status: closed ? "closed" : hit ? "tolling" : "unavailable",
  };
}

/** I-95 and I-395 lanes flip direction during the day. */
function directionOpen(c: Corridor, dir: Direction, raw: Raw): boolean {
  if (c.id !== "i95" && c.id !== "i395") return true;
  return raw.reversibleDir === dir;
}

/**
 * How slow the free lanes are next to the Express Lanes. The price per mile rises with
 * traffic, so it stands in for a live speed reading.
 */
function heat(tollPerMile: number, peak: boolean): number {
  return peak
    ? Math.min(1.6, Math.max(0.4, tollPerMile / 1.6))
    : Math.min(1, Math.max(0.1, tollPerMile / 4));
}

function evaluate(path: DrivePath, raw: Raw, incidents: TrafficIncident[], peak: boolean): DriveOption {
  const points = resample(path.coords, STEP_M);
  const priced = CORRIDORS.flatMap((c) => {
    const run = findRun(path, points, c);
    const segment = run && priceRun(run, path, raw);
    return run && segment ? [{ run, segment }] : [];
  });
  const open = priced.filter((p) => p.segment.status === "tolling" || p.segment.status === "unavailable");
  const segments = priced.map((p) => p.segment);
  const toll = open.some((p) => p.segment.price === null)
    ? null
    : Number(open.reduce((sum, p) => sum + p.segment.price!, 0).toFixed(2));
  const tollMiles = open.reduce((sum, p) => sum + p.run.miles, 0);

  const onPath = incidents.filter((i) => metersToPath([i.lon, i.lat], path.coords) < 800);
  const incidentMin = Math.min(
    18,
    onPath.reduce((sum, i) => sum + (i.severity === "major" ? 7 : i.severity === "minor" ? 3 : 2), 0)
  );
  // Rush hour slows the roads around the Express Lanes for both choices
  const localMin = peak
    ? Math.round(path.minutes * 0.12 * Math.max(0, 1 - tollMiles / Math.max(path.miles, 0.1)))
    : 0;
  const laneMin = open.length
    ? Math.max(1, Math.round(tollMiles * 0.95 * heat((toll ?? 0) / Math.max(tollMiles, 1), peak)))
    : 0;
  const delayMin = localMin + laneMin + incidentMin;
  return {
    path,
    segments,
    hasExpress: open.length > 0,
    toll,
    expressMin: path.minutes + localMin,
    freeMin: path.minutes + delayMin,
    delayMin,
    noFreeLanes: open.some((p) => p.segment.corridorId === "i66-inside"),
    incidents: onPath,
  };
}

/** Where a driver can get on and off a corridor going one way. */
function accessPoints(c: Corridor, dir: Direction): Array<[Coord, Coord]> {
  if (c.id === "i66-outside") {
    const exits = EXITS_66_OUT.filter((e) => e.dir === dir).map(
      (e): Coord => closest(c.line, (p) => Math.abs(p[0] - e.lon))
    );
    return GANTRIES_66_OUT.filter((g) => g.dir === dir[0] && g.id !== 425).flatMap((g) =>
      exits.map((e): [Coord, Coord] => [[g.lon, g.lat], e])
    );
  }
  return (OD_PAIRS[c.id] ?? [])
    .filter((p) => p.dir === dir[0])
    .map((p) => [
      [p.entryLng, p.entryLat],
      [p.exitLng, p.exitLat],
    ]);
}

/**
 * Points that pull a trip onto Express Lanes the normal route misses, such as I-66 to
 * VA-28 for a trip that would otherwise take US-50.
 */
function detours(from: Coord, to: Coord, raw: Raw, covered: Set<string>) {
  const direct = haversine(from, to);
  const found: Array<{ cost: number; point: Coord; bearing: number }> = [];
  for (const c of CORRIDORS) {
    // I-66 Inside has no separate Express Lanes, so the normal route already covers it
    if (c.id === "i66-inside") continue;
    for (const dir of c.dirs) {
      if (covered.has(`${c.id} ${dir}`) || !directionOpen(c, dir, raw)) continue;
      const forward = dir === c.dirs[0];
      let best: { cost: number; a: number; b: number } | null = null;
      for (const [on, off] of accessPoints(c, dir)) {
        const a = near(c, on).dist;
        const b = near(c, off).dist;
        const along = forward ? b - a : a - b;
        if (along < 3000) continue;
        // Skip stretches that carry the driver away from where they are going
        if (haversine(off, to) > haversine(on, to) + 1500) continue;
        const total = haversine(from, on) + along + haversine(off, to);
        if (total > direct * 1.6 + 1500) continue;
        // Highway miles go by faster than the streets on either end
        const cost = total - along * 0.35;
        if (!best || cost < best.cost) best = { cost, a, b };
      }
      if (!best) continue;
      const s = samplePath(c.line, c.cum, best.a + (best.b - best.a) * 0.6);
      found.push({
        cost: best.cost,
        point: [s.lon, s.lat],
        bearing: forward ? s.bearing : (s.bearing + 180) % 360,
      });
    }
  }
  return found.sort((a, b) => a.cost - b.cost).slice(0, 2);
}

const byFree = (a: DriveOption, b: DriveOption) => a.freeMin - b.freeMin;

/** Finds the ways to drive a trip and picks the best one with and without the Express Lanes. */
export async function compareDrives(
  from: Coord,
  to: Coord,
  raw: Raw,
  incidents: TrafficIncident[],
  peak: boolean
): Promise<DriveComparison> {
  const check = (p: DrivePath) => evaluate(p, raw, incidents, peak);
  const options = (await drivePaths(from, to)).map(check);

  const covered = new Set(options.flatMap((o) => o.segments.map((s) => `${s.corridorId} ${s.direction}`)));
  const extra = options.length
    ? await Promise.all(
        detours(from, to, raw, covered).map((d) => drivePaths(from, to, { point: d.point, bearing: d.bearing }))
      )
    : [];
  const fastest = Math.min(...options.map((o) => o.path.minutes));
  for (const path of extra.flat()) {
    const o = check(path);
    if (o.hasExpress && path.minutes <= Math.max(fastest + 10, fastest * 1.3)) options.push(o);
  }

  // Every lane of I-66 Inside is tolled at rush hour, so look for a way around it on US-50
  const isFree = (o: DriveOption) => !o.noFreeLanes && !o.path.unpricedToll;
  if (options.length && !options.some(isFree)) {
    options.push(...(await drivePaths(from, to, { point: [-77.1405, 38.869] })).map(check).filter(isFree));
  }

  if (!options.length) {
    const miles = (haversine(from, to) / MILE) * 1.25;
    options.push(
      check({
        coords: [from, to],
        miles,
        minutes: Math.max(5, Math.round(miles * 1.6 + 3)),
        via: "",
        roads: {},
        unpricedToll: null,
      })
    );
  }

  const freeWays = options.filter(isFree).sort(byFree);
  const free = freeWays[0] ?? [...options].sort(byFree)[0];
  const express =
    options
      .filter((o) => o.hasExpress && !o.path.unpricedToll)
      .sort((a, b) => a.expressMin + (a.toll ?? 12) * 0.5 - (b.expressMin + (b.toll ?? 12) * 0.5))[0] ?? null;

  let expressNote: string | null = null;
  if (!express) {
    const all = options.flatMap((o) => o.segments);
    if (all.some((s) => s.status === "closed")) {
      expressNote = "The Express Lanes on this trip are closed in your direction right now.";
    } else if (free.segments.some((s) => s.status === "free-off-peak")) {
      expressNote = "I-66 inside the Beltway is free for everyone right now.";
    }
  }

  const seen = new Set([free.path.via]);
  const otherFree = freeWays
    .filter((o) => o.freeMin <= free.freeMin + 20 && !seen.has(o.path.via) && !!seen.add(o.path.via))
    .slice(0, 2);
  return { express, expressNote, free, otherFree };
}
