import { cumulative } from "@/lib/geo";
import type { TripFeature } from "@/lib/trip-map";

type Coord = [number, number];

/** How long the slowest option takes to reach the destination. */
const RACE_MS = 1300;
/** Even a very quick option is on screen long enough to follow. */
const RACE_MIN_MS = 600;
const RIDE_MS = 1100;
const SWEEP_MS = 450;

export interface RevealFrame {
  features: TripFeature[];
  /** The recommended option has arrived. */
  landed: boolean;
  done: boolean;
}

const lengths = new WeakMap<Coord[], number[]>();
function lengthsOf(path: Coord[]): number[] {
  let cum = lengths.get(path);
  if (!cum) lengths.set(path, (cum = cumulative(path)));
  return cum;
}

const ease = (t: number) => t * t * (3 - 2 * t);
const unit = (t: number) => Math.max(0, Math.min(1, t));

/** The first part of a path, up to `meters` along it. */
function upTo(path: Coord[], meters: number): Coord[] {
  const cum = lengthsOf(path);
  if (meters >= cum[cum.length - 1]) return path;
  const i = cum.findIndex((d) => d > meters);
  const a = path[i - 1];
  const b = path[i];
  const t = (meters - cum[i - 1]) / (cum[i] - cum[i - 1]);
  return [...path.slice(0, i), [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]];
}

const withPath = (f: TripFeature, coordinates: Coord[]): TripFeature => ({
  ...f,
  geometry: { type: "LineString", coordinates },
});

const total = (f: TripFeature) => lengthsOf(f.geometry.coordinates).at(-1) ?? 0;

/** The chosen way fills in from the start, over a quiet copy of itself. */
function sweep(features: TripFeature[], t: number): TripFeature[] {
  if (t >= 1) return features;
  const alts = features.filter((f) => f.properties.kind === "alt");
  // Lane markings wait for the road beneath them
  const legs = features.filter((f) => f.properties.kind !== "alt" && f.properties.kind !== "toll");
  const under = legs
    .filter((f) => f.properties.min !== undefined)
    .map((f): TripFeature => ({ ...f, properties: { ...f.properties, kind: "alt" } }));
  let left = legs.reduce((sum, f) => sum + total(f), 0) * ease(unit(t));
  const drawn: TripFeature[] = [];
  for (const f of legs) {
    if (left <= 0) break;
    drawn.push(withPath(f, upTo(f.geometry.coordinates, left)));
    left -= total(f);
  }
  return [...alts, ...under, ...drawn];
}

/** Switching options: `ms` since the tap. */
export function sweepFrame(features: TripFeature[], ms: number): RevealFrame {
  const t = ms / SWEEP_MS;
  return { features: sweep(features, t), landed: true, done: t >= 1 };
}

/**
 * Opening a trip: every way there sets off from the start together, and the quicker ones arrive
 * first. The recommended one then fills in. A Metro trip draws its own legs in order.
 */
export function raceFrame(features: TripFeature[], ms: number): RevealFrame {
  const main = features.find((f) => f.properties.kind === "drive" && f.properties.min !== undefined);
  if (!main) {
    const t = ms / RIDE_MS;
    return { features: sweep(features, t), landed: t >= 1, done: t >= 1 };
  }
  const ways = features.filter((f) => f.properties.min !== undefined);
  const slowest = Math.max(1, ...ways.map((f) => f.properties.min!));
  const arrival = (f: TripFeature) => Math.max(RACE_MIN_MS, (RACE_MS * f.properties.min!) / slowest);

  const landsAt = arrival(main);
  const done = ms >= Math.max(RACE_MS, landsAt + SWEEP_MS);
  if (done) return { features, landed: true, done };

  const running = ways.map((f) => {
    const drawn = withPath(f, upTo(f.geometry.coordinates, total(f) * ease(unit(ms / arrival(f)))));
    return { ...drawn, properties: { ...f.properties, kind: "alt" as const } };
  });
  if (ms < landsAt) return { features: running, landed: false, done };
  const rest = features.filter((f) => f.properties.kind !== "alt");
  return { features: [...running, ...sweep(rest, (ms - landsAt) / SWEEP_MS)], landed: true, done };
}
