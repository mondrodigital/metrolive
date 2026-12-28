import type { CommutePayload } from "@/app/api/commute/route";
import type { DriveWay } from "@/lib/drive-options";

export type LaneKey = "express" | "free" | "metro";

export interface Lane {
  key: LaneKey;
  name: string;
  /** null when this option does not exist for the trip. */
  min: number | null;
  cost: string;
  /** Available, but not a sensible choice for this trip. */
  muted: boolean;
}

export interface Verdict {
  winner: LaneKey;
  title: string;
  reason: string;
  lanes: Lane[];
}

export function money(n: number): string {
  return n === 0 ? "$0" : `$${n.toFixed(2)}`;
}

/** What the person is looking at: Metro, or one of the ways to drive. */
export type Choice = "metro" | (string & {});

/** The way to drive behind a choice. Null for Metro. Falls back to the best way if prices moved on. */
export function chosenWay(c: CommutePayload, choice: Choice): DriveWay | null {
  if (choice === "metro") return null;
  return c.ways.find((w) => w.id === choice) ?? c.ways[0] ?? null;
}

export function choiceFor(c: CommutePayload, lane: LaneKey): Choice {
  if (lane === "metro") return "metro";
  return (lane === "express" && c.express.wayId) || c.freeLanes.wayId;
}

export function laneOf(way: DriveWay | null): LaneKey {
  return way === null ? "metro" : way.segments.length ? "express" : "free";
}

/** How an option compares with the recommended one. `cost` is null when its toll isn't known. */
export function compareChoice(c: CommutePayload, choice: Choice, best: Choice): { min: number; cost: number | null } {
  const of = (x: Choice) => {
    const w = chosenWay(c, x);
    return w ? { min: w.etaMin, cost: w.toll } : { min: c.metro.etaMin, cost: c.metro.totalCost };
  };
  const a = of(choice);
  const b = of(best);
  return { min: a.min - b.min, cost: a.cost === null || b.cost === null ? null : Math.round((a.cost - b.cost) * 100) / 100 };
}

/** Turns a commute result into one recommendation plus three comparable lanes. */
export function buildVerdict(c: CommutePayload): Verdict {
  const { express, freeLanes, metro } = c;
  const toll = express.totalToll;
  const saved = express.timeSavedMin;
  const onRoute = express.segments.length > 0;
  const priceUnknown = toll === null;
  const freeExpress = onRoute && toll === 0 && saved > 0;

  let winner: LaneKey =
    c.widgetSummary.winner === "free-drive" ? "free" : c.widgetSummary.winner;
  // Express Lanes that cost nothing and are faster always beat the free lanes.
  if (winner === "free" && freeExpress) winner = "express";

  // An extra toll road with no known price means the total isn't known either
  const regularToll = freeLanes.tollRoad === "I-66" && freeLanes.toll > 0 ? money(freeLanes.toll) : null;

  let title: string;
  let reason: string;
  if (winner === "express") {
    title = "Take the Express Lanes";
    reason =
      toll === 0
        ? `Saves ${saved} min with no toll`
        : `Saves ${saved} min for ${money(toll ?? 0)}`;
  } else if (winner === "metro") {
    title = "Take Metro";
    const diff = freeLanes.etaMin - metro.etaMin;
    reason =
      diff > 0
        ? `Saves ${diff} min over driving`
        : "About as fast as driving";
  } else {
    // With no free way to drive, the cheapest one still has a toll
    title = freeLanes.tollRoad ? "Drive the regular lanes" : "Drive the free lanes";
    if (freeLanes.tollRoad) {
      reason = regularToll ? `${regularToll} toll on ${freeLanes.tollRoad} inside the Beltway` : `${freeLanes.tollRoad} charges a toll`;
    } else if (onRoute && priceUnknown) {
      reason = "No Express Lane prices right now";
    } else if (onRoute && toll !== null && toll > 0) {
      reason =
        saved > 0
          ? `Express costs ${money(toll)} to save ${saved} min`
          : "Express wouldn't save any time";
    } else {
      reason =
        freeLanes.delayMin > 0
          ? `About ${freeLanes.delayMin} min of traffic`
          : "No delays expected";
    }
  }

  return {
    winner,
    title,
    reason,
    lanes: [
      {
        key: "express",
        name: "Express",
        min: onRoute || (priceUnknown && express.hasUnavailableSegment) ? express.etaMin : null,
        cost: priceUnknown ? "No price" : onRoute ? money(toll ?? 0) : "Not on route",
        muted: !onRoute,
      },
      { key: "free", name: freeLanes.tollRoad ? "Regular lanes" : "Free lanes", min: freeLanes.etaMin, cost: freeLanes.tollRoad ? regularToll ?? "Has a toll" : "$0", muted: false },
      {
        key: "metro",
        name: "Metro",
        min: metro.etaMin,
        cost: money(metro.totalCost),
        muted: !metro.metroPractical,
      },
    ],
  };
}
