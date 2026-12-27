import { bearing, cumulative, haversine, metersToPath, nearestPoint, resample, samplePath, simplify } from "@/lib/geo";
import { drivePaths, type DrivePath, type ExpressStretch } from "@/lib/osrm";
import { MAX_TIMED, timePath, type TimedSection } from "@/lib/live-times";
import { expressPaths, mixedPaths } from "@/lib/valhalla";
import {
  CORRIDOR_GEOMETRY,
  GANTRIES_66_OUT,
  OD_395_PAIRS,
  OD_495_PAIRS,
  OD_95_PAIRS,
  price66Out,
  rampName,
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

/** One way to drive the trip: a path, plus which stretches of Express Lanes to pay for. */
export interface DriveWay {
  id: string;
  /** The roads taken, such as "I-66 and VA-28". */
  via: string;
  /** What sets this way apart, such as "Express, Rt 28 to I-495". */
  note: string;
  etaMin: number;
  /** Null when the price isn't known. */
  toll: number | null;
  miles: number;
  /** Minutes lost to traffic and incidents. */
  delayMin: number;
  /** The Express Lane stretches this way pays for. */
  segments: MatchedCorridorToll[];
  routeCoords: Coord[];
  tollCoords: Coord[][];
  /** A toll road on the way that Bestlane has no price for. */
  tollRoad: string | null;
  /** Points that keep a maps app on this path. Empty for the way it would pick by itself. */
  stops: Coord[];
  /** What to tell a maps app to steer clear of so it stays on this way. */
  avoid: Array<"tolls" | "highways">;
  incidents: TrafficIncident[];
  /** The path gets on at an Express Lanes entrance, not from the regular lanes. */
  ownRamp: boolean;
  /** The time comes from live traffic, not an estimate. */
  live: boolean;
}

export interface DriveComparison {
  /** Every way worth knowing about, best first. */
  ways: DriveWay[];
  /** The best way that pays for Express Lanes. Null when there is none. */
  express: DriveWay | null;
  /** Why there is no Express option, when the reason is worth knowing. */
  expressNote: string | null;
  free: DriveWay;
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
/** The shortest stretch of Express Lanes worth offering. */
const MIN_PORTION_M = 2000;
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
  /** Where the run starts and ends in the path's evenly spaced points. */
  from: number;
  to: number;
  miles: number;
}

function near(c: Corridor, p: Coord): { dist: number; meters: number } {
  const { index, meters } = nearestPoint(p, c.line);
  return { dist: c.cum[index], meters };
}

// The same path is looked at many times over one comparison
const spaced = new WeakMap<Coord[], Map<number, Coord[]>>();
function every(coords: Coord[], step: number): Coord[] {
  let steps = spaced.get(coords);
  if (!steps) spaced.set(coords, (steps = new Map()));
  let points = steps.get(step);
  if (!points) steps.set(step, (points = resample(coords, step)));
  return points;
}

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
  return { corridor: c, dir: c.dirs[along > 0 ? 0 : 1], entry, exit, from: best[0], to: best[1], miles: Math.abs(along) / MILE };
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

/**
 * Where the I-66 Express ramps really are, from the road map, matched to the operator's toll points.
 * `price` is the longitude the toll rules use for that exit.
 */
const RAMPS_ON_66_OUT: Array<{ dir: Direction; id: number; at: Coord; label: string }> = [
  { dir: "EB", id: 401, at: [-77.5966, 38.7993], label: "Gainesville" },
  { dir: "EB", id: 402, at: [-77.5854, 38.7978], label: "University Blvd" },
  { dir: "EB", id: 404, at: [-77.5337, 38.8003], label: "Sudley Rd" },
  { dir: "EB", id: 405, at: [-77.4374, 38.8446], label: "Rt 28" },
  { dir: "EB", id: 406, at: [-77.4311, 38.8448], label: "Rt 28" },
  { dir: "EB", id: 408, at: [-77.403, 38.8518], label: "Stringfellow Rd" },
  { dir: "EB", id: 409, at: [-77.3631, 38.8588], label: "Monument Dr" },
  { dir: "EB", id: 410, at: [-77.3472, 38.862], label: "US-50" },
  { dir: "EB", id: 411, at: [-77.3084, 38.8688], label: "Rt 123" },
  { dir: "WB", id: 417, at: [-77.2146, 38.889], label: "I-495" },
  { dir: "WB", id: 413, at: [-77.2212, 38.888], label: "I-495" },
  { dir: "WB", id: 416, at: [-77.2201, 38.885], label: "I-495" },
  { dir: "WB", id: 415, at: [-77.2217, 38.8818], label: "I-495" },
  { dir: "WB", id: 418, at: [-77.2716, 38.8776], label: "Vaden Dr" },
  { dir: "WB", id: 419, at: [-77.3086, 38.8688], label: "Rt 123" },
];
const RAMPS_OFF_66_OUT: Array<{ dir: Direction; lon: number; price: number; label: string }> = [
  { dir: "EB", lon: -77.4124, price: -77.405, label: "Fairfax County Pkwy" },
  { dir: "EB", lon: -77.3141, price: -77.3055, label: "Rt 123" },
  { dir: "EB", lon: -77.2716, price: -77.269, label: "Vaden Dr" },
  { dir: "EB", lon: -77.2245, price: -77.2245, label: "I-495" },
  { dir: "WB", lon: -77.2716, price: -77.269, label: "Vaden Dr" },
  { dir: "WB", lon: -77.3026, price: -77.3055, label: "Rt 123" },
  { dir: "WB", lon: -77.3376, price: -77.36, label: "US-50" },
  { dir: "WB", lon: -77.3572, price: -77.38, label: "Monument Dr" },
  { dir: "WB", lon: -77.3949, price: -77.4015, label: "Stringfellow Rd" },
  { dir: "WB", lon: -77.4074, price: -77.441, label: "Rt 28" },
  { dir: "WB", lon: -77.4331, price: -77.441, label: "Rt 28" },
  { dir: "WB", lon: -77.4989, price: -77.515, label: "Sudley Rd" },
  { dir: "WB", lon: -77.5786, price: -77.575, label: "University Blvd" },
  { dir: "WB", lon: -77.6, price: -77.614, label: "Gainesville" },
];

/** Route numbers and first words that tell one ramp from another. */
const landmarks = (names: string[]) =>
  new Set(
    names.flatMap((n) =>
      n.split("/").flatMap((part) => [
        ...(part.match(/\b\d+\b/g) ?? []).filter((d) => !["95", "395", "495"].includes(d)),
        ...(part.trim().match(/^[A-Z][a-z]{3,}/) ?? []).filter((w) => !["Route", "Interstate", "Near", "Express", "Capital"].includes(w)),
      ])
    )
  );

/** Prices a stretch by the ramps the driver really uses. */
function priceStretch(s: ExpressStretch, raw: Raw): MatchedCorridorToll {
  if (s.road === "I-66") {
    const dir: Direction = s.to[0] > s.from[0] ? "EB" : "WB";
    const on = closest(RAMPS_ON_66_OUT.filter((r) => r.dir === dir), (r) => haversine(r.at, s.from));
    const off = closest(RAMPS_OFF_66_OUT.filter((r) => r.dir === dir), (r) => Math.abs(r.lon - s.to[0]));
    // Not a ramp the toll rules cover, so don't guess at the price
    const known = haversine(on.at, s.from) < 1500;
    const price = known ? price66Out(on.id, off.price, raw.i66OutByGantry) : null;
    return {
      corridorId: "i66-outside",
      corridorName: "I-66 Outside",
      direction: dir,
      entryLabel: known ? on.label : s.onNames[0] ?? "I-66",
      exitLabel: off.label,
      price,
      status: price === null ? "unavailable" : "tolling",
    };
  }
  const dir: Direction = s.to[1] > s.from[1] ? "NB" : "SB";
  const ids: CorridorId[] = s.road === "I-495" ? ["i495"] : ["i395", "i95"];
  const on = landmarks(s.onNames);
  const off = landmarks(s.offNames);
  // Signs settle which ramp it is when two are close together
  const gap = (at: Coord, target: Coord, label: string, seen: Set<string>) =>
    haversine(at, target) - ([...landmarks([label])].some((l) => seen.has(l)) ? 1500 : 0);
  const { id, pair } = closest(
    ids.flatMap((id) => OD_PAIRS[id]!.filter((p) => p.dir === dir[0]).map((pair) => ({ id, pair }))),
    ({ pair: p }) =>
      gap([p.entryLng, p.entryLat], s.from, p.entryLabel, on) + gap([p.exitLng, p.exitLat], s.to, p.exitLabel, off)
  );
  const c = CORRIDORS.find((x) => x.id === id)!;
  const hit = raw.i495ByOd[pair.ods[0]];
  const closed = hit?.status === "closed" || !directionOpen(c, dir, raw);
  return {
    corridorId: id,
    corridorName: c.name,
    direction: dir,
    entryLabel: cleanLabel(pair.entryLabel),
    exitLabel: cleanLabel(pair.exitLabel),
    price: closed || !hit ? null : hit.price,
    status: closed ? "closed" : hit ? "tolling" : "unavailable",
  };
}

const LANES_OF: Record<CorridorId, ExpressStretch["road"] | null> = {
  "i66-outside": "I-66",
  "i66-inside": null,
  i495: "I-495",
  i395: "I-95",
  i95: "I-95",
};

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
    // The drive leaves I-66 before the Express Lanes have an exit for it
    const on = near(c, [gate.lon, gate.lat]).dist;
    const off = near(c, closest(c.line, (p) => Math.abs(p[0] - out.lon))).dist;
    if ((off - on) * (dir === "EB" ? 1 : -1) < MIN_PORTION_M) return null;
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

/** A stretch of Express Lanes a driver could pay for, by position along the path. */
interface Portion {
  segment: MatchedCorridorToll;
  from: number;
  to: number;
  miles: number;
  /** The lanes themselves, when the path really drives in them. */
  coords?: Coord[];
}

// The only places I-66 traffic can cross between the regular and Express Lanes, confirmed on the
// road map. Every other ramp leads to or from a cross street.
const SLIP_ON_66_OUT = [
  { id: 404, dir: "EB", lon: -77.5337, label: "Sudley Rd" },
  { id: 405, dir: "EB", lon: -77.4374, label: "Rt 28" },
  { id: 423, dir: "WB", lon: -77.4243, label: "Rt 28" },
];
const SLIP_OFF_66_OUT = [
  { dir: "WB", lon: -77.4331, label: "Rt 28" },
  { dir: "WB", lon: -77.4989, label: "Sudley Rd" },
];

/** A ramp that joins the regular lanes, not a cross street: "I-95 Near Dale Boulevard". */
const isSlip = (label: string) => /^I-\d+.* Near /.test(label);

/** True when the regular lanes really connect to the Express Lanes at both ends of a portion. */
function crossesOver(run: Run, full: MatchedCorridorToll, p: Portion): boolean {
  const { entryLabel, exitLabel } = p.segment;
  const keepsOn = entryLabel === full.entryLabel;
  const keepsOff = exitLabel === full.exitLabel;
  if (run.corridor.id === "i66-outside") {
    const eb = run.dir === "EB";
    const on = !keepsOn || (eb ? run.entry[0] < -77.59 : run.entry[0] > -77.225);
    const off = !keepsOff || (eb ? run.exit[0] > -77.235 : run.exit[0] < -77.6);
    return on && off;
  }
  const pair = OD_PAIRS[run.corridor.id]!.find(
    (o) => o.dir === run.dir[0] && cleanLabel(o.entryLabel) === entryLabel && cleanLabel(o.exitLabel) === exitLabel
  );
  const joins = (label: string) => isSlip(label) || /Express Lanes (Start|End)/.test(label);
  return !!pair && (!keepsOn || joins(pair.entryLabel)) && (!keepsOff || joins(pair.exitLabel));
}

/** Shorter stretches of the same Express Lanes: get on late, get off early, or both. */
function portions(run: Run, full: MatchedCorridorToll, points: Coord[], raw: Raw): Portion[] {
  const c = run.corridor;
  const sign = c.dirs[0] === run.dir ? 1 : -1;
  const at = (p: Coord) => near(c, p).dist * sign;
  const start = at(run.entry);
  const end = at(run.exit);
  const inside = (d: number) => d > start + 800 && d < end - 800;
  const index = (d: number) => {
    let best = run.from;
    let miss = Infinity;
    for (let i = run.from; i <= run.to; i++) {
      const m = Math.abs(at(points[i]) - d);
      if (m < miss) {
        miss = m;
        best = i;
      }
    }
    return best;
  };
  const make = (d1: number, d2: number, entryLabel: string, exitLabel: string, price: number | null) =>
    d2 - d1 < MIN_PORTION_M || price === null
      ? []
      : [
          {
            segment: { ...full, entryLabel, exitLabel, price, status: "tolling" as const },
            from: index(d1),
            to: index(d2),
            miles: (d2 - d1) / MILE,
          },
        ];

  if (c.id === "i66-outside") {
    const lonAt = (lon: number) => at(closest(c.line, (p) => Math.abs(p[0] - lon)));
    const first = closest(
      GANTRIES_66_OUT.filter((g) => g.dir === run.dir[0] && g.id !== 425),
      (g) => haversine(run.entry, [g.lon, g.lat])
    );
    const ons = [
      { id: first.id, d: start, label: full.entryLabel },
      ...SLIP_ON_66_OUT.filter((g) => g.dir === run.dir && g.id !== first.id)
        .map((g) => ({ id: g.id, d: lonAt(g.lon), label: g.label }))
        .filter((g) => inside(g.d)),
    ];
    const offs = [
      { lon: run.exit[0], d: end, label: full.exitLabel },
      ...SLIP_OFF_66_OUT.filter((e) => e.dir === run.dir)
        .map((e) => ({ lon: e.lon, d: lonAt(e.lon), label: e.label }))
        .filter((e) => inside(e.d)),
    ];
    return ons.flatMap((on) =>
      offs.flatMap((off) =>
        on === ons[0] && off === offs[0]
          ? []
          : make(on.d, off.d, on.label, off.label, price66Out(on.id, off.lon, raw.i66OutByGantry))
      )
    );
  }

  return (OD_PAIRS[c.id] ?? []).flatMap((p) => {
    if (p.dir !== run.dir[0]) return [];
    const on = cleanLabel(p.entryLabel);
    const off = cleanLabel(p.exitLabel);
    const keepsOn = on === full.entryLabel;
    const keepsOff = off === full.exitLabel;
    if (keepsOn && keepsOff) return [];
    const d1 = keepsOn ? start : at([p.entryLng, p.entryLat]);
    const d2 = keepsOff ? end : at([p.exitLng, p.exitLat]);
    if (!keepsOn && !(isSlip(p.entryLabel) && inside(d1))) return [];
    if (!keepsOff && !(isSlip(p.exitLabel) && inside(d2))) return [];
    const hit = raw.i495ByOd[p.ods[0]];
    return make(d1, d2, on, off, hit && hit.status !== "closed" ? hit.price : null);
  });
}

/** What a minute is worth when ranking ways, in dollars. */
const DOLLARS_PER_MIN = 0.75;
const score = (w: { etaMin: number; toll: number | null }) => w.etaMin + (w.toll ?? 12) / DOLLARS_PER_MIN;

const incidentCost = (i: TrafficIncident) => (i.severity === "major" ? 7 : i.severity === "minor" ? 3 : 2);

interface Evaluation {
  ways: DriveWay[];
  covered: string[];
  closed: boolean;
  freeInside: boolean;
  /** Meters along the path where Express Lanes could start or end. */
  breaks: number[];
  /** The stretches this path really drives in Express Lanes, in meters along it. */
  lanes: Array<[number, number]>;
}

/**
 * The fewest points that keep a maps app on this path: the middle of each long stretch where it
 * leaves the usual route. A maps app shows each one as a stop, so more would get in the way.
 */
function guidePoints(points: Coord[], usual: DrivePath): Coord[] {
  const runs: Array<[number, number]> = [];
  let start = -1;
  points.forEach((p, i) => {
    const away = metersToPath(p, usual.coords) > 250;
    if (away && start < 0) start = i;
    if (start >= 0 && (!away || i === points.length - 1)) {
      runs.push([start, i]);
      start = -1;
    }
  });
  const longest = Math.max(0, ...runs.map(([a, b]) => b - a));
  return runs
    .filter(([a, b]) => b - a >= Math.max(8, longest * 0.4))
    .sort((x, y) => y[1] - y[0] - (x[1] - x[0]))
    .slice(0, 2)
    .sort((x, y) => x[0] - y[0])
    .map(([a, b]) => points[Math.round((a + b) / 2)]);
}

/** Prices every sensible mix of Express and regular lanes along one path. */
function evaluate(
  path: DrivePath,
  usual: DrivePath | null,
  raw: Raw,
  incidents: TrafficIncident[],
  peak: boolean,
  timed: TimedSection[] | null = null
): Evaluation {
  const points = every(path.coords, STEP_M);
  const stretches = (path.express ?? []).map((s) => ({ s, segment: priceStretch(s, raw) }));
  const priced = CORRIDORS.flatMap((c) => {
    if (stretches.some(({ s }) => s.road === LANES_OF[c.id])) return [];
    const run = findRun(path, points, c);
    const segment = run && priceRun(run, path, raw);
    return run && segment ? [{ run, segment }] : [];
  });
  const open = priced.filter((p) => p.segment.status === "tolling" || p.segment.status === "unavailable");
  const tollMiles =
    open.reduce((sum, p) => sum + p.run.miles, 0) + stretches.reduce((sum, { s }) => sum + s.miles, 0);

  const onPath = incidents
    .filter((i) => metersToPath([i.lon, i.lat], path.coords) < 800)
    .map((incident) => {
      const spot: Coord = [incident.lon, incident.lat];
      const at = nearestPoint(spot, points).index;
      return { incident, at };
    });
  // Rush hour slows the roads around the Express Lanes for every choice
  const localMin = peak
    ? Math.round(path.minutes * 0.12 * Math.max(0, 1 - tollMiles / Math.max(path.miles, 0.1)))
    : 0;

  // For each corridor: stay in the regular lanes, pay for all of it, or pay for part of it
  const choices: Array<{ run: Run; perMile: number; picks: Array<Portion | null>; whole: Portion }> = open.map(({ run, segment }) => {
    const all: Portion = { segment, from: run.from, to: run.to, miles: run.miles };
    const perMile = 0.95 * heat((segment.price ?? 0) / Math.max(run.miles, 1), peak);
    // Every lane of I-66 Inside is tolled when tolls are on, so there is nothing to choose
    const picks: Array<Portion | null> =
      segment.corridorId === "i66-inside"
        ? [all]
        : // Lanes this path doesn't use: just the regular ones, or a crossover onto Express further along
          path.express
          ? [null]
          : [null, ...[all, ...portions(run, segment, points, raw)].filter((p) => crossesOver(run, segment, p))];
    return { run, perMile, picks, whole: all };
  });
  // Express Lanes this path really drives in, with any regular miles on the same road around them
  for (const { s, segment } of stretches) {
    const at = (p: Coord) => nearestPoint(p, points).index;
    const all: Portion = { segment, from: at(s.from), to: at(s.to), miles: s.miles, coords: s.coords };
    const c = CORRIDORS.find((x) => x.id === segment.corridorId)!;
    const run = findRun(path, points, c);
    choices.push({
      run: { ...(run ?? { corridor: c, dir: segment.direction, entry: s.from, exit: s.to, from: all.from, to: all.to }), miles: Math.max(run?.miles ?? 0, s.miles) },
      perMile: 0.95 * heat((segment.price ?? 0) / Math.max(s.miles, 1), peak),
      picks: [all],
      whole: all,
    });
  }
  const mixes = choices.reduce<Array<Array<Portion | null>>>(
    (acc, c) => acc.flatMap((m) => c.picks.map((p) => [...m, p])),
    [[]]
  );

  const meters = path.miles * MILE;
  const share = (test: RegExp) =>
    Object.entries(path.roads).reduce((sum, [n, m]) => sum + (test.test(n) ? m : 0), 0) / meters;
  const interstate = share(/^I-/);
  const local = Math.max(0, 1 - share(/./));
  const plain =
    interstate < 0.05
      ? local > 0.5
        ? "Back roads"
        : "Main roads"
      : local > 0.35
      ? "Highway and back roads"
      : "Regular lanes";
  // On an Express path, one point just past the ramp puts a maps app in the right lanes
  const ramp = path.express?.[0].coords;
  const stops = ramp ? [resample(ramp, 250)[1] ?? ramp[0]] : usual ? guidePoints(points, usual) : [];
  const usesInside66 = priced.some((p) => p.segment.corridorId === "i66-inside");

  const ways = mixes.map((mix): DriveWay => {
    const paid = mix.filter((p) => p !== null).sort((a, b) => a.from - b.from);
    const inPaid = (i: number) => paid.some((p) => i >= p.from && i <= p.to);
    const laneMin = choices.reduce(
      (sum, c, k) => sum + Math.max(0, c.run.miles - (mix[k]?.miles ?? 0)) * c.perMile,
      0
    );
    const hits = onPath.filter((o) => !inPaid(o.at)).map((o) => o.incident);
    let clearMin = path.minutes;
    let delayMin =
      localMin + Math.round(laneMin) + Math.min(18, hits.reduce((sum, i) => sum + incidentCost(i), 0));
    if (timed) {
      // Express Lanes are priced to keep moving, and the traffic beside them isn't theirs
      const moving = (s: TimedSection) =>
        paid.some(
          (p) =>
            p.segment.corridorId !== "i66-inside" &&
            (s.from + s.to) / 2 > p.from * STEP_M &&
            (s.from + s.to) / 2 < p.to * STEP_M
        );
      const seconds = timed.reduce((sum, s) => sum + (moving(s) ? s.clear : s.now), 0);
      clearMin = timed.reduce((sum, s) => sum + s.clear, 0) / 60;
      delayMin = Math.max(0, Math.round(seconds / 60 - clearMin));
      clearMin = Math.round(seconds / 60) - delayMin;
    }
    const toll = path.unpricedToll || paid.some((p) => p.segment.price === null)
      ? null
      : Number(paid.reduce((sum, p) => sum + p.segment.price!, 0).toFixed(2));
    const first = paid[0]?.segment;
    return {
      id: `${path.via}|${paid.map((p) => `${p.segment.entryLabel}>${p.segment.exitLabel}`).join("|")}`,
      via: path.via,
      note: !first
        ? path.unpricedToll
          ? `Uses the ${path.unpricedToll}`
          : plain
        : `Express Lanes, ${paid.map((p) => `${rampName(p.segment.entryLabel)} to ${rampName(p.segment.exitLabel)}`).join(" and ")}`,
      etaMin: Math.max(1, clearMin + delayMin),
      toll,
      miles: Number(path.miles.toFixed(1)),
      delayMin,
      segments: [
        ...paid.map((p) => p.segment),
        ...(paid.length ? priced.filter((p) => p.segment.status === "free-off-peak").map((p) => p.segment) : []),
      ],
      routeCoords: path.coords,
      tollCoords: paid.map((p) => simplify(p.coords ?? points.slice(p.from, p.to + 1), 12)),
      tollRoad: path.unpricedToll,
      stops,
      // Maps can treat I-66 inside the Beltway as a toll road even while it's free, so don't steer off it
      avoid:
        toll !== 0 || usesInside66 ? [] : interstate < 0.05 && local > 0.5 ? ["tolls", "highways"] : ["tolls"],
      incidents: hits,
      ownRamp: !!path.express,
      live: !!timed,
    };
  });

  const whole = mixes.findIndex((m) => m.every((p, k) => p === choices[k].whole));
  // Lanes that are closed in this direction can't be driven at all
  const shut = stretches.some((p) => p.segment.status === "closed");
  return {
    ways: shut ? [] : shortlist(dropWorse(ways, ways[whole])),
    covered: priced.map((p) => `${p.segment.corridorId} ${p.segment.direction}`),
    closed: shut || priced.some((p) => p.segment.status === "closed"),
    freeInside: priced.some((p) => p.segment.status === "free-off-peak"),
    lanes: path.express ? choices.flatMap((c) => c.picks.flatMap((p): Array<[number, number]> => (p?.coords ? [[p.from * STEP_M, p.to * STEP_M]] : []))) : [],
    breaks: [
      ...new Set(
        choices.flatMap((c) =>
          c.picks.flatMap((p) => (p && p.segment.corridorId !== "i66-inside" ? [p.from * STEP_M, p.to * STEP_M] : []))
        )
      ),
    ],
  };
}

const isExpress = (w: DriveWay) => w.segments.length > 0;

/** On the same road, paying more has to save time. */
function dropWorse(ways: DriveWay[], full: DriveWay | undefined): DriveWay[] {
  return ways.filter(
    (w, k) =>
      !ways.some((o, i) => {
        if (i === k || o.toll === null || w.toll === null) return false;
        // Keep the whole Express stretch next to the free one, even when it saves nothing
        if (w === full && !isExpress(o)) return false;
        return o.toll <= w.toll && o.etaMin <= w.etaMin && (o.toll < w.toll || o.etaMin < w.etaMin || i < k);
      })
  );
}

/** The best few on one road, always with the quickest among them. */
function shortlist(ways: DriveWay[]): DriveWay[] {
  const ranked = [...ways].sort((a, b) => score(a) - score(b));
  const quickest = [...ways].sort((a, b) => a.etaMin - b.etaMin)[0];
  return ranked.filter((w, i) => i < 4 || w === quickest || w.toll === 0);
}

/** True when most of path `a` runs along path `b`. */
function sameRoad(a: DrivePath, b: DrivePath): boolean {
  const pts = every(a.coords, 300);
  return pts.filter((p) => metersToPath(p, b.coords) < 120).length / pts.length > 0.88;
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

/** Points on the regular lanes of every road that has separate Express Lanes open this way. */
function regularLanes(paths: DrivePath[], raw: Raw): Coord[] {
  const out = new Map<string, Coord>();
  for (const path of paths) {
    const points = every(path.coords, STEP_M);
    for (const c of CORRIDORS) {
      if (c.id === "i66-inside") continue;
      const run = findRun(path, points, c);
      if (!run || !directionOpen(c, run.dir, raw)) continue;
      // Exact corners of the path, so each one sits on the road itself
      for (const f of [0.3, 0.5, 0.7]) {
        const p = path.coords[nearestPoint(points[Math.round(run.from + (run.to - run.from) * f)], path.coords).index];
        out.set(p.join(), p);
      }
    }
  }
  return [...out.values()].slice(0, 24);
}

/**
 * Swaps the estimated times for live ones on the paths that matter most, and leaves out the rest,
 * since an estimate can look quicker than a live time. Changes nothing without live traffic.
 */
async function useLiveTimes(
  paths: DrivePath[],
  results: Evaluation[],
  raw: Raw,
  incidents: TrafficIncident[],
  peak: boolean,
  limit: number
) {
  const best = (i: number, test: (w: DriveWay) => boolean = () => true) =>
    Math.min(...results[i].ways.filter(test).map(score));
  const rank = (test?: (w: DriveWay) => boolean) =>
    paths.map((_, i) => i).filter((i) => best(i, test) < Infinity).sort((a, b) => best(a, test) - best(b, test));
  const soonest = (i: number) => Math.min(...results[i].ways.filter(isExpress).map((w) => w.etaMin));
  const quickExpress = rank(isExpress).sort((a, b) => soonest(a) - soonest(b))[0];
  // The best free way, the best value Express and the quickest Express always make the cut
  const picked = [...new Set([rank((w) => w.toll === 0)[0], rank(isExpress)[0], quickExpress, ...rank()])]
    .filter((i) => i !== undefined)
    .slice(0, limit);
  const timed = await Promise.all(picked.map((i) => timePath(paths[i].coords, results[i].breaks, results[i].lanes)));

  const live = new Map<number, Evaluation>();
  picked.forEach((i, k) => {
    const t = timed[k];
    if (t) live.set(i, evaluate(paths[i], i === 0 ? null : paths[0], raw, incidents, peak, t));
  });
  const free = (r: Evaluation | undefined) => r?.ways.find((w) => w.toll === 0);
  const anchor = [...live.keys()].find((i) => free(live.get(i)));
  // Without a live free way to compare against, estimates all round are fairer
  if (!live.size || (anchor === undefined && results.some(free))) return;

  const hasExpress = [...live.values()].some((r) => r.ways.some(isExpress));
  const clear = (w: DriveWay) => w.etaMin - w.delayMin;
  const scale = anchor === undefined ? 1 : clear(free(live.get(anchor))!) / Math.max(1, clear(free(results[anchor])!));
  results.forEach((r, i) => {
    if (live.has(i)) results[i] = live.get(i)!;
    // Express Lanes keep moving, so an estimate still holds up if theirs couldn't be timed
    else if (!hasExpress || picked.includes(i)) r.ways = r.ways.filter(isExpress).map((w) => ({ ...w, etaMin: Math.max(1, Math.round(w.etaMin * scale)) }));
    else r.ways = [];
  });
}

/** Finds the ways to drive a trip and ranks them by time and price. */
export async function compareDrives(
  from: Coord,
  to: Coord,
  raw: Raw,
  incidents: TrafficIncident[],
  peak: boolean,
  /** Only the free and Express answers are needed, so time just those. */
  brief = false
): Promise<DriveComparison> {
  const [main, back] = await Promise.all([drivePaths(from, to), mixedPaths(from, to, 0)]);
  const paths = [...main];
  const results: Evaluation[] = [];
  const add = (p: DrivePath) => {
    paths.push(p);
    results.push(evaluate(p, main[0] ?? null, raw, incidents, peak));
  };
  results.push(...main.map((p, i) => evaluate(p, i === 0 ? null : main[0], raw, incidents, peak)));

  let expressDown = false;
  if (main.length) {
    const covered = new Set(results.flatMap((r) => r.covered));
    // The second service allows one question a second
    const pause = () => new Promise((r) => setTimeout(r, 1050));
    const askExpress = async (avoid: Coord[]) => {
      const first = await expressPaths(from, to, avoid);
      if (first) return first;
      await pause();
      return expressPaths(from, to, avoid);
    };
    const second = async (extra: Promise<DrivePath[][]>) => {
      const regular = regularLanes(main, raw);
      await pause();
      let express = regular.length ? await askExpress(regular) : [];
      await pause();
      const mixed = await mixedPaths(from, to, 0.4);
      if (express && !express.length) {
        // The usual route misses the Express Lanes, so steer off it and off the regular lanes they run beside
        const side = regularLanes((await extra).flat(), raw);
        if (side.length) {
          await pause();
          const mid = main[0].coords[Math.floor(main[0].coords.length / 2)];
          express = await askExpress([...side, mid]);
        }
      }
      return { express, mixed };
    };
    const extras = Promise.all(
      detours(from, to, raw, covered).map((d) => drivePaths(from, to, { point: d.point, bearing: d.bearing }))
    );
    const [extra, { express: lanes, mixed }] = await Promise.all([extras, second(extras)]);
    expressDown = lanes === null;
    const fastest = Math.min(...main.map((p) => p.minutes));
    for (const p of extra.flat()) {
      if (p.minutes <= Math.max(fastest + 10, fastest * 1.3) && !paths.some((o) => sameRoad(p, o) && sameRoad(o, p))) {
        add(p);
      }
    }
    // The second service assumes quicker driving, so put its times on the first one's scale
    const twin = mixed.flatMap((p) => main.filter((o) => sameRoad(p, o)).map((o) => o.minutes / (p.exactMinutes ?? p.minutes)));
    const scale = Math.min(1.35, Math.max(1, twin[0] ?? 1.15));
    for (const p of [...(lanes ?? []), ...mixed, ...back]) {
      const minutes = Math.round((p.exactMinutes ?? p.minutes) * scale);
      if (minutes > Math.max(fastest + 15, fastest * 1.5)) continue;
      // Express Lanes run beside the regular ones, so only compare like with like
      if (paths.some((o) => !!o.express === !!p.express && sameRoad(p, o))) continue;
      add({ ...p, minutes });
    }
  }

  const isFree = (w: DriveWay) => w.toll === 0;
  // Every lane of I-66 Inside is tolled at rush hour, so look for a way around it on US-50
  if (results.some((r) => r.ways.length) && !results.some((r) => r.ways.some(isFree))) {
    const around = await drivePaths(from, to, { point: [-77.1405, 38.869] });
    around.forEach(add);
  }
  await useLiveTimes(paths, results, raw, incidents, peak, brief ? 2 : MAX_TIMED);
  let ways = results.flatMap((r) => r.ways);

  if (!ways.length) {
    const miles = (haversine(from, to) / MILE) * 1.25;
    const guess: DrivePath = {
      coords: [from, to],
      miles,
      minutes: Math.max(5, Math.round(miles * 1.6 + 3)),
      via: "Fastest roads",
      roads: {},
      unpricedToll: null,
    };
    ways = evaluate(guess, null, raw, incidents, peak).ways.map((w) => ({ ...w, note: "Rough estimate" }));
  }

  ways.sort((a, b) => score(a) - score(b));
  // The same stretch of Express Lanes from its own ramp beats one worked out from the regular lanes
  const paidFor = (w: DriveWay) => w.segments.map((x) => `${x.corridorId} ${x.entryLabel}>${x.exitLabel}`).join("|");
  const real = new Set(ways.filter((w) => w.ownRamp).map(paidFor));
  ways = ways.filter((w) => w.ownRamp || !isExpress(w) || !real.has(paidFor(w)));
  const ids = new Set<string>();
  ways = ways.filter((w) => !ids.has(w.id) && !!ids.add(w.id));
  const free = ways.filter(isFree).sort((a, b) => a.etaMin - b.etaMin)[0] ??
    [...ways].sort((a, b) => (a.toll ?? 99) - (b.toll ?? 99))[0];
  // The one to weigh against the free lanes: the best value that saves real time, or else the quickest
  const paid = ways.filter((w) => isExpress(w) && !w.tollRoad);
  const express =
    paid.find((w) => w.etaMin <= free.etaMin - 3) ?? [...paid].sort((a, b) => a.etaMin - b.etaMin)[0] ?? null;
  let expressNote: string | null = null;
  if (!express) {
    if (results.some((r) => r.closed)) {
      expressNote = "The Express Lanes on this trip are closed in your direction right now.";
    } else if (results.some((r) => r.freeInside)) {
      expressNote = "I-66 inside the Beltway is free for everyone right now.";
    } else if (expressDown) {
      expressNote = "We couldn't check the Express Lanes just now. Try again in a minute.";
    }
  }
  // Paying to arrive later than a cheaper way is never worth a line in the list
  const beaten = (w: DriveWay) =>
    isExpress(w) &&
    ways.some((o) => o !== w && o.toll !== null && o.etaMin <= w.etaMin && o.toll < (w.toll ?? Infinity));
  const quickest = Math.min(...ways.map((w) => w.etaMin));
  return {
    ways: ways
      .filter((w) => w === express || !beaten(w))
      .filter((w) => w === free || w === express || w.etaMin <= Math.max(quickest + 20, quickest * 1.6))
      .filter((w, i) => i < 12 || w === free || w === express || w.etaMin === quickest),
    express,
    expressNote,
    free,
  };
}
