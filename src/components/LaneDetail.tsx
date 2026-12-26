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

/** What one way to drive costs, and what it saves next to the best free way. */
export function WayDetail({ way, commute }: { way: DriveWay; commute: CommutePayload }) {
  const { freeLanes, metro } = commute;
  const saved = freeLanes.etaMin - way.etaMin;
  const paid = way.segments.length > 0;
  return (
    <div className="bl-lane-detail">
      {way.segments.map((s, i) => (
        <Row
          key={i}
          label={`${s.corridorName} ${s.direction}`}
          note={`${s.entryLabel} to ${s.exitLabel}`}
          value={formatPrice(s.price, s.status)}
        />
      ))}
      {paid && (
        <Row
          label="Next to the best free way"
          note={
            saved > 0 && way.toll !== null && way.toll > 0
              ? `${money(way.toll / saved)} for each minute saved`
              : undefined
          }
          value={saved > 0 ? `Saves ${saved} min` : saved < 0 ? `${-saved} min slower` : "Same time"}
        />
      )}
      {way.tollRoad && (
        <p className="bl-note">
          The {way.tollRoad} charges a toll. Check the roadside sign for the price.
        </p>
      )}
      <Row
        label="Traffic"
        note={`${way.miles} mi`}
        value={way.delayMin > 0 ? `About +${way.delayMin} min` : "Normal"}
      />
      {way.incidents.slice(0, 2).map((i) => (
        <Row key={i.id} label={i.type} note={i.location} value={i.route} />
      ))}
      <Row label="Parking, not included" value={metro.driveParkingNote} />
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
