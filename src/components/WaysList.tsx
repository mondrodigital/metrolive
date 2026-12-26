"use client";

import { useState } from "react";
import type { CommutePayload } from "@/app/api/commute/route";
import { money, type Choice } from "@/lib/verdict";
import { MetroTrip, WayDetail } from "./LaneDetail";

const SHOWN = 5;

interface WaysListProps {
  commute: CommutePayload;
  best: Choice;
  chosen: Choice;
  onChoose: (choice: Choice) => void;
}

/** Every way to make the trip, best first. The chosen one opens in place and is the one on the map. */
export default function WaysList({ commute, best, chosen, onChoose }: WaysListProps) {
  const [all, setAll] = useState(false);
  const { ways, metro } = commute;
  const rows = [
    ...ways.map((w) => ({
      id: w.id as Choice,
      min: w.etaMin,
      title: w.via,
      note: w.note,
      cost: w.toll === null ? "Has a toll" : money(w.toll),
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
      detail: <MetroTrip commute={commute} />,
    },
  ];
  // The recommendation leads. Metro follows it when it makes sense, and goes last when it doesn't.
  const rank = (r: (typeof rows)[number]) =>
    r.id === best ? -1 : r.id === "metro" ? (metro.metroPractical ? 2.5 : 99) : ways.findIndex((w) => w.id === r.id);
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
                {tag && <small>{tag}</small>}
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
    </section>
  );
}
