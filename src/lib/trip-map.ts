import type { CommutePayload } from "@/app/api/commute/route";
import { cumulative, nearestDistOnPath } from "@/lib/geo";
import { CORRIDOR_GEOMETRY } from "@/lib/toll-corridors";
import { VIVID_LINE_COLOR } from "@/lib/train-model";
import { LINE_ORDER, type LineCode, type Network } from "@/lib/types";
import type { LaneKey } from "@/lib/verdict";

type Coord = [number, number];
export type TripKind = "drive" | "toll" | "walk" | "rail";

export interface TripFeature {
  type: "Feature";
  properties: { kind: TripKind; color: string };
  geometry: { type: "LineString"; coordinates: Coord[] };
}

/** The one color that always means "your route". */
export const ROUTE_BLUE = "#2478ff";

const ON_CORRIDOR_M = 260;
const AT_STATION_M = 260;

const line = (kind: TripKind, coordinates: Coord[], color = ROUTE_BLUE): TripFeature => ({
  type: "Feature",
  properties: { kind, color },
  geometry: { type: "LineString", coordinates },
});

/** Meters from a point to a polyline, measured to its segments because corridor points are sparse. */
function metersToPath(p: Coord, path: Coord[]): number {
  const kx = 111_320 * Math.cos((p[1] * Math.PI) / 180);
  const ky = 110_540;
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const ax = (path[i - 1][0] - p[0]) * kx;
    const ay = (path[i - 1][1] - p[1]) * ky;
    const dx = (path[i][0] - path[i - 1][0]) * kx;
    const dy = (path[i][1] - path[i - 1][1]) * ky;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** The stretches of the drive that run on the Express Lanes the trip is priced for. */
export function tollStretches(c: CommutePayload): Coord[][] {
  const paths = [...new Set(c.express.segments.map((s) => s.corridorId))].map(
    (id) => CORRIDOR_GEOMETRY[id]
  );
  if (!paths.length) return [];
  const runs: Coord[][] = [];
  let run: Coord[] = [];
  for (const p of c.routeCoords) {
    if (paths.some((path) => metersToPath(p, path) < ON_CORRIDOR_M)) {
      run.push(p);
    } else {
      if (run.length > 1) runs.push(run);
      run = [];
    }
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

/** The Metro ride as line-colored track, with at most one transfer. */
function railLegs(c: CommutePayload, net: Network): TripFeature[] {
  const a = c.metro.originStation;
  const b = c.metro.destStation;
  const cums = new Map<LineCode, number[]>();
  const at = (code: LineCode, p: { lon: number; lat: number }) => {
    const path = net.lines[code].display;
    if (!cums.has(code)) cums.set(code, cumulative(path));
    const hit = nearestDistOnPath(path, cums.get(code)!, p.lon, p.lat);
    return hit.meters < AT_STATION_M ? hit.dist : null;
  };
  const leg = (code: LineCode, from: number, to: number) => {
    const cum = cums.get(code)!;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    const pts = net.lines[code].display.filter((_, i) => cum[i] >= lo && cum[i] <= hi);
    return line("rail", from <= to ? pts : pts.reverse(), VIVID_LINE_COLOR[code]);
  };

  // Prefer the line of the next train when it serves both stations
  const next = c.metro.nextTrain?.line;
  const order = next ? [next, ...LINE_ORDER.filter((l) => l !== next)] : LINE_ORDER;
  for (const code of order) {
    const da = at(code, a);
    const db = at(code, b);
    if (da !== null && db !== null) return [leg(code, da, db)];
  }

  let best: { meters: number; legs: () => TripFeature[] } | null = null;
  for (const one of order) {
    const da = at(one, a);
    if (da === null) continue;
    for (const two of LINE_ORDER) {
      const db = two === one ? null : at(two, b);
      if (db === null) continue;
      for (const s of net.stations) {
        const t1 = at(one, s);
        const t2 = t1 === null ? null : at(two, s);
        if (t1 === null || t2 === null) continue;
        const meters = Math.abs(t1 - da) + Math.abs(db - t2);
        if (!best || meters < best.meters) {
          best = { meters, legs: () => [leg(one, da, t1), leg(two, t2, db)] };
        }
      }
    }
  }
  return best ? best.legs() : [];
}

/** Everything the map draws for a trip, for the one option the person is looking at. */
export function tripFeatures(c: CommutePayload, lane: LaneKey, net: Network | null): TripFeature[] {
  if (lane === "metro") {
    const { accessCoords, egressCoords, accessMode } = c.metro;
    return [
      ...(accessCoords.length > 1 ? [line(accessMode === "drive" ? "drive" : "walk", accessCoords)] : []),
      ...(net ? railLegs(c, net) : []),
      ...(egressCoords.length > 1 ? [line("walk", egressCoords)] : []),
    ];
  }
  if (c.routeCoords.length < 2) return [];
  return [
    line("drive", c.routeCoords),
    ...(lane === "express" ? tollStretches(c).map((r) => line("toll", r, "#ffffff")) : []),
  ];
}
