"use client";

import type { CommutePayload } from "@/app/api/commute/route";
import { buildVerdict, type LaneKey, type Verdict } from "@/lib/verdict";
import { CarIcon, TrainIcon } from "./icons";

export interface RouteItem {
  id: string;
  from: string;
  to: string;
  /** undefined while loading, null when the check failed. */
  commute: CommutePayload | null | undefined;
}

interface RoutesHomeProps {
  items: RouteItem[];
  /** False when these are suggestions because nothing is saved or used yet. */
  own: boolean;
  hiddenCount: number;
  onShowAll: () => void;
  onOpen: (id: string) => void;
}

const BEST_NAME: Record<LaneKey, string> = {
  express: "Express Lanes",
  free: "Free lanes",
  metro: "Metro",
};

/** The regular lanes aren't always free, so their name comes with the prices. */
const bestName = (v: Verdict) =>
  v.winner === "free" ? v.lanes.find((l) => l.key === "free")!.name : BEST_NAME[v.winner];

/** One row per route: the best time large on the left, then what it is, what it costs, and the alternatives. */
export default function RoutesHome({ items, own, hiddenCount, onShowAll, onOpen }: RoutesHomeProps) {
  return (
    <section aria-label={own ? "Your routes" : "Popular routes"}>
      {!own && <h2 className="bl-list-title">Popular routes</h2>}
      {items.map((r) => {
        const v = r.commute ? buildVerdict(r.commute) : null;
        const best = v?.lanes.find((l) => l.key === v.winner);
        const others = v?.lanes.filter((l) => l.key !== v.winner && l.min !== null) ?? [];
        return (
          <button
            key={r.id}
            type="button"
            className={"bl-route" + (r.commute === undefined ? " is-loading" : "")}
            onClick={() => onOpen(r.id)}
            aria-label={
              `${r.from} to ${r.to}. ` +
              (best && v
                ? `Best: ${bestName(v)}, ${best.min} minutes, ${best.cost}`
                : "Show route")
            }
          >
            <span className="bl-route-time">
              <strong>{best?.min ?? "–"}</strong>
              <span>min</span>
            </span>
            <span className="bl-route-main">
              <span className="bl-route-meta">
                {best && v ? (
                  <>
                    <span className="bl-best">{bestName(v)}</span>
                    <span>{best.cost}</span>
                  </>
                ) : (
                  <span>{r.commute === null ? "Couldn't check this route" : "Checking…"}</span>
                )}
              </span>
              <span className="bl-route-name">
                <b>{r.from}</b> to <b>{r.to}</b>
              </span>
              <span className="bl-route-others">
                {others.map((l) => (
                  <span key={l.key} className={l.muted ? "is-muted" : undefined}>
                    {l.key === "metro" ? <TrainIcon /> : <CarIcon />}
                    {l.name === "Free lanes" ? "Free" : l.name === "Regular lanes" ? "Regular" : l.name} <b>{l.min} min</b> {l.cost}
                  </span>
                ))}
              </span>
            </span>
          </button>
        );
      })}
      {hiddenCount > 0 && (
        <button type="button" className="bl-action" onClick={onShowAll}>
          Show {hiddenCount} more
        </button>
      )}
    </section>
  );
}
