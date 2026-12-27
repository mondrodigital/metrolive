"use client";

import { useState } from "react";
import type { ParkingOption, ParkingPayload } from "@/lib/parking";
import { Chevron } from "./icons";

const SHOWN = 5;

const pricesAt = (p: { lat: number; lon: number }) =>
  `https://spothero.com/search?latitude=${p.lat.toFixed(5)}&longitude=${p.lon.toFixed(5)}`;

/** The one-line way in, on the route screen. */
export function ParkingRow({
  list,
  chosen,
  onOpen,
}: {
  list: ParkingPayload | null;
  chosen: ParkingOption | null;
  onOpen: () => void;
}) {
  if (!list || (list.available && list.options.length < 2 && !chosen)) return null;
  return (
    <button type="button" className="bl-parking-head" onClick={onOpen}>
      <span className="bl-parking-p" aria-hidden="true">
        P
      </span>
      <span className="bl-pick-name">{chosen ? chosen.name : "Choose parking"}</span>
      <span className="bl-parking-meta">
        {chosen ? `${chosen.walkMin} min walk` : list.options.length ? `${list.options.length} nearby` : null}
      </span>
      <span className="bl-parking-chev">
        <Chevron />
      </span>
    </button>
  );
}

interface ParkingPickerProps {
  destName: string;
  dest: { lat: number; lon: number };
  list: ParkingPayload | null;
  chosen: ParkingOption | null;
  onChoose: (option: ParkingOption | null) => void;
  onDone: () => void;
}

/** Garages and lots near the destination, matching the pins on the map. */
export default function ParkingPicker({ destName, dest, list, chosen, onChoose, onDone }: ParkingPickerProps) {
  const [all, setAll] = useState(false);
  const options = list?.options ?? [];
  const visible = options.filter((o, i) => all || i < SHOWN || o.id === chosen?.id);

  return (
    <section aria-label="Parking">
      <div className="bl-tripline">
        <button type="button" className="bl-circle bl-back-circle" aria-label="Back to the route" onClick={onDone}>
          <Chevron />
        </button>
        <h1 className="bl-parking-title">Park near {destName}</h1>
        <button type="button" className="bl-go" onClick={onDone}>
          Done
        </button>
      </div>
      <div className="bl-picks" role="group" aria-label="Garages and lots">
        {visible.map((o) => (
          <div key={o.id} className={"bl-pick is-parking" + (chosen?.id === o.id ? " is-on" : "")}>
            <button
              type="button"
              className="bl-pick-main"
              aria-pressed={chosen?.id === o.id}
              onClick={() => onChoose(chosen?.id === o.id ? null : o)}
            >
              <span className="bl-pick-min">
                <b>{o.walkMin}</b> min walk
              </span>
              <span className="bl-pick-name">{o.name}</span>
            </button>
            {o.paid === false ? (
              <span className="bl-pick-cost">Free</span>
            ) : (
              <a className="bl-pick-price" href={pricesAt(o)} target="_blank" rel="noopener noreferrer">
                Price
              </a>
            )}
          </div>
        ))}
      </div>
      {options.length === 0 && (
        <a className="bl-btn-primary" href={pricesAt(dest)} target="_blank" rel="noopener noreferrer">
          Find parking on SpotHero
        </a>
      )}
      {visible.length < options.length && (
        <button type="button" className="bl-action" onClick={() => setAll(true)}>
          Show {options.length - visible.length} more
        </button>
      )}
      {options.length > 0 && <p className="bl-note">Prices open in SpotHero.</p>}
    </section>
  );
}
