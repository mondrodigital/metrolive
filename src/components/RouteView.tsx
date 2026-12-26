"use client";

import type { CommutePayload } from "@/app/api/commute/route";
import type { ParkingOption } from "@/app/api/parking/route";
import { getMapsGoUrl } from "@/lib/saved-places";
import { buildVerdict, choiceFor, chosenWay, laneOf, type Choice } from "@/lib/verdict";
import ParkingPicker from "./ParkingPicker";
import WaysList from "./WaysList";
import { Chevron, EditIcon, SwapIcon } from "./icons";

interface RouteViewProps {
  from: string;
  to: string;
  commute: CommutePayload | null;
  loading: boolean;
  failed: boolean;
  /** The option being shown on the map and broken down below. */
  choice: Choice;
  onChoose: (choice: Choice) => void;
  /** The garage directions should go to. Null means the destination itself. */
  parking: ParkingOption | null;
  onParking: (option: ParkingOption | null) => void;
  onBack: () => void;
  onEdit: () => void;
  onSwap: () => void;
  onRetry: () => void;
  onShare: () => void;
  onSavePlace: (() => void) | null;
  onRemove: (() => void) | null;
}

export default function RouteView(p: RouteViewProps) {
  const verdict = p.commute ? buildVerdict(p.commute) : null;
  const way = p.commute ? chosenWay(p.commute, p.choice) : null;
  const lane = laneOf(way);

  return (
    <>
      <div className="bl-tripline">
        <button type="button" className="bl-circle bl-back-circle" aria-label="Back to your routes" onClick={p.onBack}>
          <Chevron />
        </button>
        <button
          type="button"
          className="bl-trip-edit"
          aria-label={`${p.from} to ${p.to}. Change route`}
          onClick={p.onEdit}
        >
          <span>
            <b>{p.from}</b> to <b>{p.to}</b>
          </span>
          <EditIcon />
        </button>
        <button type="button" className="bl-circle" aria-label="Swap direction" onClick={p.onSwap}>
          <SwapIcon />
        </button>
      </div>

      {verdict && p.commute ? (
        <div className={"bl-verdict" + (p.loading ? " is-loading" : "")} aria-busy={p.loading}>
          <div className="bl-verdict-head">
            <div aria-live="polite">
              <h1>{verdict.title}</h1>
              <p>{verdict.reason}</p>
            </div>
            <a
              className="bl-go"
              href={way ? getMapsGoUrl(p.parking ?? p.commute.to, "drive", way.stops) : getMapsGoUrl(p.commute.to, "transit")}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={way && p.parking ? `Start directions to ${p.parking.name}` : "Start directions in your maps app"}
            >
              Go
            </a>
          </div>
          <div className="bl-lanes" role="group" aria-label="Ways to get there">
            {verdict.lanes.map((l) => (
              <button
                key={l.key}
                type="button"
                className={
                  "bl-lane" +
                  (l.key === verdict.winner ? " is-best" : "") +
                  (l.muted ? " is-muted" : "")
                }
                aria-pressed={lane === l.key}
                disabled={l.min === null}
                onClick={() => p.onChoose(choiceFor(p.commute!, l.key))}
              >
                <span className="bl-lane-name">{l.name}</span>
                <strong>
                  {l.min === null ? (
                    "–"
                  ) : (
                    <>
                      {l.min}
                      <small> min</small>
                    </>
                  )}
                </strong>
                <span className="bl-lane-cost">{l.cost}</span>
              </button>
            ))}
          </div>
          {p.commute.express.note && <p className="bl-note">{p.commute.express.note}</p>}
          {way && (
            <ParkingPicker
              key={`${p.commute.to.lat},${p.commute.to.lon}`}
              dest={p.commute.to}
              destName={p.to}
              driveMin={way.etaMin}
              chosen={p.parking}
              onChoose={p.onParking}
            />
          )}
          <WaysList
            key={`${p.from}>${p.to}`}
            commute={p.commute}
            best={choiceFor(p.commute, verdict.winner)}
            chosen={way?.id ?? "metro"}
            onChoose={p.onChoose}
          />
          <footer className="bl-foot">
            <span>Updated {p.commute.updatedAtET}</span>
            <span className="bl-actions">
              {p.onSavePlace && (
                <button type="button" className="bl-action" onClick={p.onSavePlace}>
                  Save place
                </button>
              )}
              {p.onRemove && (
                <button type="button" className="bl-action" onClick={p.onRemove}>
                  Remove
                </button>
              )}
              <button type="button" className="bl-action" onClick={p.onShare}>
                Share
              </button>
            </span>
          </footer>
        </div>
      ) : p.failed ? (
        <div className="bl-empty" role="alert">
          <p>We couldn&apos;t compare this route. Check the addresses or try again.</p>
          <button type="button" className="bl-btn" onClick={p.onRetry}>
            Try again
          </button>
        </div>
      ) : (
        <div className="bl-verdict is-loading" aria-busy="true">
          <div className="bl-verdict-head">
            <div>
              <h1>Comparing your options…</h1>
              <p>Checking tolls, traffic, and Metro</p>
            </div>
          </div>
          <div className="bl-lanes">
            {["Express", "Free lanes", "Metro"].map((n) => (
              <div key={n} className="bl-lane">
                <span className="bl-lane-name">{n}</span>
                <strong>–</strong>
                <span className="bl-lane-cost">&nbsp;</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
