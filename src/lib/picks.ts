import type { CommutePayload } from "@/app/api/commute/route";
import type { DriveWay } from "@/lib/drive-options";
import { joinNames } from "@/lib/osrm";
import { rampName } from "@/lib/toll-corridors";
import { metersToPath, resample } from "@/lib/geo";
import { buildVerdict, choiceFor, money, type Choice } from "@/lib/verdict";

type Coord = [number, number];

/** One of the few options worth choosing between. */
export interface Pick {
  choice: Choice;
  /** What it's good for, such as "Fastest". The roads when it has no special claim. */
  title: string;
  note: string | null;
  min: number;
  cost: string;
  best: boolean;
  /** Null for Metro. */
  way: DriveWay | null;
}

const MAX_PICKS = 4;

export const costOf = (w: DriveWay) => {
  if (w.toll !== null) return w.toll === 0 ? "Free" : money(w.toll);
  // A toll we can't price is different from Express Lanes whose price has gone missing
  return w.segments.some((x) => x.status === "unavailable") ? "No price" : "Toll";
};

const roadsOf = (w: DriveWay) => w.via.split(/, | and /);

/** Narrows every way there to a short list. `chosen` is always on it, even when it came from the full list. */
export function pickWays(c: CommutePayload, chosen: Choice): Pick[] {
  const best = choiceFor(c, buildVerdict(c).winner);
  const free = c.freeLanes.etaMin;
  const picks: Pick[] = [];

  const add = (w: DriveWay | undefined, title?: string) => {
    if (!w || picks.some((p) => p.choice === w.id)) return;
    // Which lanes, and where to get on, since that's not where the regular lanes start
    const lanes = w.segments.filter((x) => x.corridorId !== "i66-inside");
    const road = lanes.length
      ? `${joinNames([...new Set(lanes.map((x) => x.corridorName.split(" ")[0]))])} Express from ${rampName(lanes[0].entryLabel)}`
      : w.via;
    // With nothing special to say about it, the road itself is the name
    const plain = !title && !w.segments.length;
    const kind = w.note === "Regular lanes" ? null : w.note;
    picks.push({
      choice: w.id,
      title: title ?? (plain ? "" : "Express"),
      note: plain ? kind : road,
      min: w.etaMin,
      cost: costOf(w),
      best: w.id === best,
      way: w,
    });
  };
  const addMetro = (title?: string) => {
    if (picks.some((p) => p.choice === "metro")) return;
    picks.push({
      choice: "metro",
      title: title ?? "Metro",
      note: title ? "Metro" : `From ${c.metro.originStation.name}`,
      min: c.metro.etaMin,
      cost: money(c.metro.totalCost),
      best: best === "metro",
      way: null,
    });
  };

  const byId = (id: string | null) => c.ways.find((w) => w.id === id);
  if (best === "metro") addMetro("Best pick");
  else add(byId(best), "Best pick");
  const bestMin = picks[0]?.min ?? free;

  const fastest = [...c.ways].filter((w) => !w.tollRoad).sort((a, b) => a.etaMin - b.etaMin)[0];
  if (fastest && fastest.etaMin < bestMin) add(fastest, "Fastest");
  if (best !== c.freeLanes.wayId) add(byId(c.freeLanes.wayId), c.freeLanes.tollRoad ? undefined : "Best free way");
  // Paying or not is the main question, so Express is always here, even when it saves nothing
  const hasExpress = picks.some((p) => p.way?.segments.length);
  if (!hasExpress) add(byId(c.express.wayId), "Express");
  else if (c.express.timeSavedMin >= 3) add(byId(c.express.wayId), "Cheaper Express");

  const metroFits = c.metro.metroPractical && c.metro.etaMin <= bestMin + 25;
  // Fill up with different roads, not the same road at another price
  for (const w of c.ways) {
    if (picks.length >= MAX_PICKS - (metroFits && best !== "metro" ? 1 : 0)) break;
    if (w.toll === 0 && !picks.some((p) => p.way?.via === w.via)) add(w);
  }
  if (metroFits && picks.length < MAX_PICKS) addMetro();
  if (chosen === "metro") addMetro();
  else add(byId(chosen));

  // The rest go by a road that sets them apart from the others on the list
  for (const p of picks) {
    if (p.title || !p.way) continue;
    const taken = new Set(picks.flatMap((o) => (o !== p && o.way ? roadsOf(o.way) : [])));
    const roads = roadsOf(p.way);
    const own = roads.find((r) => !taken.has(r) && !picks.some((o) => o.title === `Via ${r}`));
    p.title = `Via ${own ?? roads[0]}`;
    p.note = p.way.via === roads[0] ? p.note : p.way.via;
  }
  return picks;
}

/**
 * Good spots along each path for its label, best first. Prefers the part of the road no other
 * option uses, so it's clear which line a label belongs to.
 */
export function labelSpots(ways: DriveWay[]): Map<string, Coord[]> {
  const out = new Map<string, Coord[]>();
  ways.forEach((w, k) => {
    const pts = resample(w.routeCoords, Math.max(200, (w.miles * 1609) / 36)).slice(2, -2);
    const others = ways.filter((o) => o !== w).map((o) => o.routeCoords);
    const gap = pts.map((p) => Math.min(4000, ...others.map((o) => metersToPath(p, o))));
    const middle = (pts.length - 1) * (0.5 + 0.17 * (k % 2 ? 1 : -1) * Math.ceil(k / 2));
    const order = pts
      .map((p, i) => ({ p, cost: Math.abs(i - middle) - (gap[i] > 250 ? 1000 + gap[i] / 100 : 0) }))
      .sort((a, b) => a.cost - b.cost);
    out.set(w.id, order.map((o) => o.p));
  });
  return out;
}
