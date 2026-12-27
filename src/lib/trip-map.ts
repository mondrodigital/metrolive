import type { CommutePayload } from "@/app/api/commute/route";
import type { DriveWay } from "@/lib/drive-options";
import { cumulative, nearestDistOnPath } from "@/lib/geo";
import { VIVID_LINE_COLOR } from "@/lib/train-model";
import { LINE_ORDER, type LineCode, type Network } from "@/lib/types";

type Coord = [number, number];
export type TripKind = "drive" | "toll" | "walk" | "rail" | "alt";

export interface TripFeature {
  type: "Feature";
  properties: { kind: TripKind; color: string; choice?: string; /** Minutes, for a whole way to drive. */ min?: number };
  geometry: { type: "LineString"; coordinates: Coord[] };
}

/** The one color that always means "your route". */
export const ROUTE_BLUE = "#2478ff";

const AT_STATION_M = 260;

const line = (kind: TripKind, coordinates: Coord[], color = ROUTE_BLUE): TripFeature => ({
  type: "Feature",
  properties: { kind, color },
  geometry: { type: "LineString", coordinates },
});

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

/** Everything the map draws for a trip: the one way to drive being looked at, or Metro when `way` is null. */
export function tripFeatures(c: CommutePayload, way: DriveWay | null, net: Network | null, parking: { lat: number; lon: number } | null = null, others: DriveWay[] = []): TripFeature[] {
  if (!way) {
    const { accessCoords, egressCoords, accessMode } = c.metro;
    return [
      ...(accessCoords.length > 1 ? [line(accessMode === "drive" ? "drive" : "walk", accessCoords)] : []),
      ...(net ? railLegs(c, net) : []),
      ...(egressCoords.length > 1 ? [line("walk", egressCoords)] : []),
    ];
  }
  const walk = parking ? [line("walk", [[parking.lon, parking.lat], [c.to.lon, c.to.lat]])] : [];
  // The options not chosen sit underneath, and can be tapped
  const alts = others.map((o) => {
    const f = line("alt", o.routeCoords);
    return { ...f, properties: { ...f.properties, choice: o.id, min: o.etaMin } };
  });
  const drive = line("drive", way.routeCoords);
  drive.properties.min = way.etaMin;
  return [...alts, drive, ...walk, ...way.tollCoords.map((r) => line("toll", r, "#ffffff"))];
}
