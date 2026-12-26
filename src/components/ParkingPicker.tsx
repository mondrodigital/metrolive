"use client";

import { useEffect, useState } from "react";
import { findParking, type ParkingOption, type ParkingPayload } from "@/lib/parking";
import { Chevron } from "./icons";

const SHOWN = 4;

interface ParkingPickerProps {
  dest: { lat: number; lon: number };
  destName: string;
  /** Minutes to drive there the way that's chosen. */
  driveMin: number;
  chosen: ParkingOption | null;
  onChoose: (option: ParkingOption | null) => void;
}

function facts(o: ParkingOption): string {
  return [
    `${o.walkMin} min walk`,
    o.paid === null ? null : o.paid ? "paid" : "free",
    o.spaces ? `${o.spaces} spaces` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

async function loadParking(lat: number, lon: number): Promise<ParkingPayload> {
  try {
    const r = await fetch(`/api/parking?lat=${lat}&lon=${lon}`);
    const d = r.ok ? ((await r.json()) as ParkingPayload) : null;
    if (d?.available) return d;
  } catch {
    // Fall through and ask from here
  }
  const options = await findParking(lat, lon).catch(() => null);
  return { options: options ?? [], available: options !== null };
}

/** Garages and lots near the destination. Choosing one sends directions there. Hidden when there's little to choose from. */
export default function ParkingPicker({ dest, destName, driveMin, chosen, onChoose }: ParkingPickerProps) {
  const [data, setData] = useState<ParkingPayload | null>(null);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const { lat, lon } = dest;

  useEffect(() => {
    let live = true;
    void loadParking(lat, lon).then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, [lat, lon]);

  if (!data) return null;
  const { options } = data;
  if (data.available && options.length < 2 && !chosen) return null;
  const visible = all ? options : options.slice(0, SHOWN);
  const pick = (o: ParkingOption | null) => {
    onChoose(o);
    setOpen(false);
  };

  return (
    <section className="bl-parking" aria-label="Parking">
      <button type="button" className="bl-parking-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="bl-parking-p" aria-hidden="true">
          P
        </span>
        <span className="bl-way-name">
          {chosen ? `Park at ${chosen.name}` : `Find parking near ${destName}`}
          <small>
            {chosen
              ? `${driveMin} min drive, then ${chosen.walkMin} min walk`
              : options.length
              ? `${options.length} places, closest is a ${options[0].walkMin} min walk`
              : "Check prices and open spots"}
          </small>
        </span>
        <span className={"bl-parking-chev" + (open ? " is-open" : "")}>
          <Chevron />
        </span>
      </button>
      {open && (
        <div className="bl-parking-list">
          {visible.map((o) => (
            <button
              key={o.id}
              type="button"
              className="bl-parking-row"
              aria-pressed={chosen?.id === o.id}
              onClick={() => pick(o)}
            >
              <span className="bl-way-name">
                {o.name}
                <small>{facts(o)}</small>
              </span>
              <span className="bl-parking-do">{chosen?.id === o.id ? "Chosen" : "Park here"}</span>
            </button>
          ))}
          <div className="bl-actions">
            {!all && options.length > SHOWN && (
              <button type="button" className="bl-action" onClick={() => setAll(true)}>
                Show {options.length - SHOWN} more
              </button>
            )}
            {chosen && (
              <button type="button" className="bl-action" onClick={() => pick(null)}>
                Go to the door instead
              </button>
            )}
            <a
              className="bl-action"
              href={`https://spothero.com/search?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Prices and open spots on SpotHero
            </a>
          </div>
          <p className="bl-note">
            {options.length
              ? "Bestlane doesn't have live prices or space counts. Check hours before you go."
              : "The parking list isn't loading right now."}
          </p>
        </div>
      )}
    </section>
  );
}
