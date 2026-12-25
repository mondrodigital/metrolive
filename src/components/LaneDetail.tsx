"use client";

import type { CommutePayload } from "@/app/api/commute/route";
import { getTollStatusBadge } from "@/lib/saved-places";
import { formatPrice } from "@/lib/toll-format";
import { VIVID_LINE_COLOR } from "@/lib/train-model";
import { LINE_META } from "@/lib/types";
import { money, type LaneKey } from "@/lib/verdict";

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

/** The full breakdown behind one lane: toll segments, traffic, or the Metro time and fare split. */
export default function LaneDetail({ lane, commute }: { lane: LaneKey; commute: CommutePayload }) {
  const { express, freeLanes, metro } = commute;

  if (lane === "express") {
    const level = getTollStatusBadge(express.totalToll);
    return (
      <div className="bl-lane-detail">
        {express.segments.length === 0 ? (
          <p className="bl-note">
            {express.totalToll === null
              ? "Express Lane prices aren't available right now. Check the roadside sign before you enter."
              : express.note ?? "There are no Express Lanes near this trip."}
          </p>
        ) : (
          <>
            <Row label="Route" note={`${express.distanceMiles} mi`} value={express.via} />
            {express.segments.map((s, i) => (
              <Row
                key={i}
                label={`${s.corridorName} ${s.direction}`}
                note={`${s.entryLabel} to ${s.exitLabel}`}
                value={formatPrice(s.price, s.status)}
              />
            ))}
          </>
        )}
        {express.dollarsPerMinSaved !== null && express.timeSavedMin > 0 && (
          <Row label="Cost per minute saved" value={money(express.dollarsPerMinSaved)} />
        )}
        {level && (
          <Row
            label="Price level"
            value={level.label === "Surging" ? "High" : level.label === "Cheap" ? "Low" : "Normal"}
          />
        )}
      </div>
    );
  }

  if (lane === "free") {
    return (
      <div className="bl-lane-detail">
        <Row label="Route" note={`${freeLanes.distanceMiles} mi`} value={freeLanes.via || "Fastest roads"} />
        {freeLanes.tollRoad && (
          <p className="bl-note">
            Every quick way there uses {freeLanes.tollRoad}, which charges a toll. Check the
            roadside sign for the price.
          </p>
        )}
        <Row
          label="Traffic"
          value={freeLanes.delayMin > 0 ? `+${freeLanes.delayMin} min` : "Normal"}
        />
        {freeLanes.nearbyIncidents.slice(0, 2).map((i) => (
          <Row key={i.id} label={i.type} note={i.location} value={i.route} />
        ))}
        {freeLanes.otherWays.map((w) => (
          <Row key={w.via} label={`Or take ${w.via}`} value={`${w.etaMin} min`} />
        ))}
        <Row label="Parking, not included" value={metro.driveParkingNote} />
      </div>
    );
  }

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
