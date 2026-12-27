"use client";

import type { CommutePayload } from "@/app/api/commute/route";
import type { DriveWay } from "@/lib/drive-options";
import { formatPrice } from "@/lib/toll-format";
import { VIVID_LINE_COLOR } from "@/lib/train-model";
import { LINE_META } from "@/lib/types";
import { money } from "@/lib/verdict";

function Row({ label, note, value }: { label: React.ReactNode; note?: string; value: React.ReactNode }) {
  return (
    <div className="bl-row">
      <span className="bl-row-label">
        {label}
        {note && <small>{note}</small>}
      </span>
      <span className="bl-row-value">{value}</span>
    </div>
  );
}

/** The deal in one sentence: what it costs and what that buys. */
function theDeal(toll: number | null, saved: number): string {
  if (toll === null) return "The price isn't available right now. Check the sign before you get on.";
  if (saved <= 0) return `Paying ${money(toll)} doesn't save time on this trip right now.`;
  const each = saved > 1 ? `, or ${money(toll / saved)} a minute` : "";
  return `Pay ${money(toll)} to get there about ${saved} min sooner${each}.`;
}

/** One way to drive: what you pay, where you get on and off, and what you get for it. */
export function WayDetail({ way, commute }: { way: DriveWay; commute: CommutePayload }) {
  const saved = commute.freeLanes.etaMin - way.etaMin;
  const paid = way.segments.filter((s) => s.status !== "free-off-peak");
  return (
    <div className="bl-lane-detail">
      {paid.length > 0 && <p className="bl-deal">{theDeal(way.toll, saved)}</p>}
      {paid.map((s, i) => (
        <Row
          key={i}
          label={s.corridorId === "i66-inside" ? "I-66 inside the Beltway" : `${s.corridorName.split(" ")[0]} Express Lanes`}
          note={
            s.corridorId === "i66-inside"
              ? `Every lane is tolled at rush hour. Off at ${s.exitLabel}`
              : `On at ${s.entryLabel}, off at ${s.exitLabel}`
          }
          value={formatPrice(s.price, s.status)}
        />
      ))}
      {paid.length > 1 && way.toll !== null && <Row label="Total toll" value={money(way.toll)} />}
      {way.tollRoad && (
        <p className="bl-note">
          The {way.tollRoad} charges a toll that isn't included. Check the roadside sign for the price.
        </p>
      )}
      <Row
        label="Traffic"
        note={`${way.miles} mi`}
        value={way.delayMin > 0 ? `${way.live ? "" : "About "}+${way.delayMin} min` : "Normal"}
      />
      {way.incidents.slice(0, 2).map((i) => (
        <Row key={i.id} label={i.type} note={i.location} value={i.route} />
      ))}
    </div>
  );
}

/** The Metro trip, step by step, with the fare split. */
export function MetroTrip({ commute }: { commute: CommutePayload }) {
  const { metro } = commute;
  const next = metro.nextTrain;
  const live = next !== null && next.minutes !== null;
  return (
    <div className="bl-lane-detail">
      {!metro.metroPractical && (
        <p className="bl-note">
          Metro isn&apos;t practical here. The closest station is {metro.destWalkMiles} mi from your
          destination.
        </p>
      )}
      <Row
        label={`${metro.accessMode === "walk" ? "Walk" : "Drive"} to ${metro.originStation.name}`}
        note={`${metro.originAccessMiles} mi`}
        value={`${metro.accessMin} min`}
      />
      <Row
        label={
          <span className="bl-train-label">
            {live ? "Next train" : "Typical wait"}
            {next && (
              <span
                className="mini-badge"
                style={{ background: VIVID_LINE_COLOR[next.line], color: LINE_META[next.line].text }}
              >
                {LINE_META[next.line].name[0]}
              </span>
            )}
          </span>
        }
        note={next ? `toward ${next.destination}` : undefined}
        value={live && next.minutes === 0 ? "Now" : `${live ? next.minutes : metro.waitMin} min`}
      />
      <Row label={`Ride to ${metro.destStation.name}`} value={`${metro.railMin} min`} />
      <Row
        label="Walk to your destination"
        note={`${metro.destWalkMiles} mi`}
        value={`${metro.egressMin} min`}
      />
      <Row label={`Fare, ${metro.isPeak ? "peak" : "off-peak"}`} value={money(metro.fare)} />
      {metro.parkingFee > 0 && <Row label="Station parking" value={money(metro.parkingFee)} />}
    </div>
  );
}
