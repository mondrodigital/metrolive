"use client";

import type { CommutePayload } from "@/app/api/commute/route";
import { useState } from "react";
import type { ParkingOption, ParkingPayload } from "@/lib/parking";
import type { Pick } from "@/lib/picks";
import { getMapsGoUrl } from "@/lib/saved-places";
import { buildVerdict, choiceFor, chosenWay, compareChoice, money, type Choice, type Verdict } from "@/lib/verdict";
import MoreMenu from "./MoreMenu";
import { ParkingRow } from "./ParkingPicker";
import Rolling from "./Rolling";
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
  /** The short list, which the map also shows. */
  picks: Pick[];
  /** The garage directions should go to. Null means the destination itself. */
  parking: ParkingOption | null;
  parkingList: ParkingPayload | null;
  onOpenParking: () => void;
  onBack: () => void;
  onEdit: () => void;
  onSwap: () => void;
  onRetry: () => void;
  onShare: () => void;
  onSavePlace: (() => void) | null;
  onRemove: (() => void) | null;
}

/** The recommendation, or how the option being looked at differs from it. */
function Headline({ commute, verdict, chosen }: { commute: CommutePayload; verdict: Verdict; chosen: Choice }) {
  const best = choiceFor(commute, verdict.winner);
  if (chosen === best) {
    return (
      <div aria-live="polite">
        <h1>{verdict.title}</h1>
        <p>{verdict.reason}</p>
      </div>
    );
  }
  const { min, cost } = compareChoice(commute, chosen, best);
  const time = min === 0 ? "Same time" : min > 0 ? "min slower" : "min faster";
  const [before, after] =
    cost === null
      ? [chosenWay(commute, chosen)?.segments.some((x) => x.status === "unavailable") ? "No price right now" : "Has a toll", ""]
      : cost === 0
      ? ["Same price as the best pick", ""]
      : cost > 0
      ? ["Costs ", " more than the best pick"]
      : ["Saves ", " over the best pick"];
  const amount = cost ? Math.abs(cost) : null;
  return (
    <div>
      <h1 aria-hidden="true">
        {min !== 0 && <Rolling value={Math.abs(min)} format={(n) => String(Math.round(n))} />} {time}
      </h1>
      <p aria-hidden="true">
        {before}
        {amount !== null && <Rolling value={amount} format={money} />}
        {after}
      </p>
      <span className="bl-sr" aria-live="polite">
        {min !== 0 && Math.abs(min)} {time}. {before}
        {amount !== null && money(amount)}
        {after}
      </span>
    </div>
  );
}

export default function RouteView(p: RouteViewProps) {
  const verdict = p.commute ? buildVerdict(p.commute) : null;
  const way = p.commute ? chosenWay(p.commute, p.choice) : null;
  const chosen: Choice = way?.id ?? "metro";
  const [more, setMore] = useState(false);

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
            <Headline commute={p.commute} verdict={verdict} chosen={chosen} />
            <a
              className="bl-go"
              href={
                way
                  ? getMapsGoUrl(
                      p.commute.to,
                      "driving",
                      [...way.stops.map(([lon, lat]) => ({ lat, lon })), ...(p.parking ? [p.parking] : [])],
                      way.avoid
                    )
                  : getMapsGoUrl(p.commute.to, "transit")
              }
              target="_blank"
              rel="noopener noreferrer"
              aria-label={way && p.parking ? `Start directions to ${p.parking.name}, then ${p.to}` : "Start directions in your maps app"}
            >
              Go
            </a>
          </div>
          <div className="bl-picks" role="group" aria-label="Ways to get there">
            {p.picks.map((o) => (
              <button
                key={o.choice}
                type="button"
                className={"bl-pick bl-pick-main" + (o.choice === chosen ? " is-on" : "")}
                aria-pressed={o.choice === chosen}
                onClick={() => p.onChoose(o.choice)}
              >
                <span className="bl-pick-min">
                  <b>{o.min}</b> min
                </span>
                <span className="bl-pick-name">
                  {o.title}
                  {o.note && (
                    <span className="bl-pick-note">
                      <small>{o.note}</small>
                    </span>
                  )}
                </span>
                <span className="bl-pick-cost">{o.cost}</span>
              </button>
            ))}
          </div>
          {p.commute.express.priceNote && <p className="bl-note">{p.commute.express.priceNote}</p>}
          {way && <ParkingRow list={p.parkingList} chosen={p.parking} onOpen={p.onOpenParking} />}
          {way && p.parking && (
            <a
              className="bl-action"
              href={getMapsGoUrl(p.commute.to, "walking")}
              target="_blank"
              rel="noopener noreferrer"
            >
              Parked? Walk to {p.to}
            </a>
          )}
          <button type="button" className="bl-action" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? "Show less" : `See all ${p.commute.ways.length + 1} ways`}
          </button>
          {more && (
            <>
              {p.commute.express.note && <p className="bl-note">{p.commute.express.note}</p>}
              <WaysList
                commute={p.commute}
                best={choiceFor(p.commute, verdict.winner)}
                chosen={chosen}
                onChoose={p.onChoose}
              />
            </>
          )}
          <footer className="bl-foot">
            <span>
              {p.commute.freeLanes.delaySource === "live-traffic" ? "Live traffic" : "Estimated times"}, {p.commute.updatedAtET}
            </span>
            <MoreMenu
              actions={[
                ...(p.onSavePlace ? [{ label: "Save place", onSelect: p.onSavePlace }] : []),
                { label: "Share", onSelect: p.onShare },
                ...(p.onRemove ? [{ label: "Remove from your routes", onSelect: p.onRemove }] : []),
              ]}
            />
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
              <p>&nbsp;</p>
            </div>
          </div>
          <div className="bl-picks">
            {[0, 1, 2].map((n) => (
              <div key={n} className="bl-pick bl-pick-main bl-pick-wait" />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
