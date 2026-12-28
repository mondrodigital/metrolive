"use client";

import { useState } from "react";
import type { CommutePayload } from "@/app/api/commute/route";
import { costOf } from "@/lib/picks";
import { money, type Choice } from "@/lib/verdict";
import { MetroTrip, WayDetail } from "./LaneDetail";

const SHOWN = 6;

interface WaysListProps {
  commute: CommutePayload;
  best: Choice;
  chosen: Choice;
  onChoose: (choice: Choice) => void;
}

/** Every way to make the trip. The chosen one opens in place and is the one on the map. */
export default function WaysList({ commute, best, chosen, onChoose }: WaysListProps) {
  const [all, setAll] = useState(false);
  const { ways, metro } = commute;
  const rows = [
    ...ways.map((w) => ({
      id: w.id as Choice,
      min: w.etaMin,
      title: w.via,
      note: w.note,
      cost: w.toll === null && costOf(w) === "Toll" ? "Has a toll" : costOf(w),
      saves: w.toll ? commute.freeLanes.etaMin - w.etaMin : 0,
      detail: <WayDetail way={w} commute={commute} />,
    })),
    {
      id: "metro" as Choice,
      min: metro.etaMin,
      title: "Metro",
      note: metro.metroPractical
        ? `${metro.originStation.name} to ${metro.destStation.name}`
        : "Not practical for this trip",
      cost: money(metro.totalCost),
      saves: 0,
      detail: <MetroTrip commute={commute} />,
    },
  ];
  // The recommendation leads, then quickest to slowest, so the price of each saved minute is easy to follow
  const rank = (r: (typeof rows)[number]) =>
    r.id === best ? -1 : r.id === "metro" && !metro.metroPractical ? 9999 : r.min;
  rows.sort((a, b) => rank(a) - rank(b));
  const quickest = Math.min(...ways.map((w) => w.etaMin), metro.metroPractical ? metro.etaMin : Infinity);
  const bestMin = rows.find((r) => r.id === best)?.min;
  const visible = rows.filter((r, i) => all || i < SHOWN || r.id === chosen);
  const hidden = rows.length - visible.length;

  return (
    <section className="bl-ways" aria-label="Every way there">
      <h2 className="bl-sub-title">{rows.length} ways there</h2>
      {visible.map((r) => {
        const open = r.id === chosen;
        const tag = r.id === best ? "Best" : r.min === quickest && r.min !== bestMin ? "Fastest" : null;
        return (
          <div key={r.id} className={"bl-way" + (open ? " is-open" : "")}>
            <button type="button" className="bl-way-head" aria-expanded={open} onClick={() => onChoose(r.id)}>
              <span className="bl-way-time">
                <b>{r.min}</b> min
              </span>
              <span className="bl-way-name">
                {r.title}
                <small>{r.note}</small>
              </span>
              <span className="bl-way-cost">
                {r.cost}
                {tag && <small className="is-tag">{tag}</small>}
                {r.saves > 0 && <small>saves {r.saves} min</small>}
              </span>
            </button>
            {open && r.detail}
          </div>
        );
      })}
      {hidden > 0 && (
        <button type="button" className="bl-action" onClick={() => setAll(true)}>
          Show {hidden} more
        </button>
      )}
      <p className="bl-note">
        Tolls are live. Drive times are estimates, so treat a minute or two as a tie.
      </p>
      <details className="bl-how">
        <summary>How tolls work here</summary>
        <ul>
          <li>Express Lanes are extra lanes next to the regular ones. The regular lanes stay free.</li>
          <li>The price rises and falls with traffic. You pay what the sign says when you get on.</li>
          <li>You can pay for just part of the trip, so a short stretch costs less.</li>
          <li>I-66 inside the Beltway is different: at rush hour, every lane is tolled in the busy direction.</li>
          <li>You need an E-ZPass. With 3 or more people and an E-ZPass Flex set to HOV, it&apos;s free.</li>
        </ul>
      </details>
    </section>
  );
}
