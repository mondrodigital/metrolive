"use client";

import type { CorridorId } from "@/lib/toll-corridors";
import type { TollsPayload } from "@/lib/tolls-service";
import type { TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import IncidentSummaryCard from "./IncidentSummaryCard";
import TollHistoryChart from "./TollHistoryChart";
import TollStrip from "./TollStrip";
import { Chevron } from "./icons";

interface RoadsTabProps {
  tolls: TollsPayload | null;
  tollsDown: boolean;
  dirGroup: "eb-nb" | "wb-sb";
  onDirGroupChange: (d: "eb-nb" | "wb-sb") => void;
  onFocusCorridor: (id: CorridorId) => void;
  traffic: TrafficPayload | null;
  trafficDown: boolean;
  onSelectIncident: (inc: TrafficIncident) => void;
  showCameras: boolean;
  onToggleCameras: () => void;
  historyOpen: boolean;
  onHistoryOpen: (open: boolean) => void;
}

/** The state always reports cameras, so none at all means the feed is down, not that roads are clear. */
export function hasRoadReports(t: TrafficPayload | null): t is TrafficPayload {
  return t !== null && t.counts.cameras + t.counts.incidents > 0;
}

export default function RoadsTab(p: RoadsTabProps) {
  return (
    <>
      <TollStrip
        tolls={p.tolls}
        unavailable={p.tollsDown}
        dirGroup={p.dirGroup}
        onDirGroupChange={p.onDirGroupChange}
        onFocusCorridor={p.onFocusCorridor}
      />
      <section className={"bl-disc" + (p.historyOpen ? " is-open" : "")}>
        <button
          type="button"
          className="bl-disc-head"
          aria-expanded={p.historyOpen}
          onClick={() => p.onHistoryOpen(!p.historyOpen)}
        >
          <span className="bl-disc-label">Toll history</span>
          <span className="bl-disc-text">When prices peak</span>
          <Chevron />
        </button>
        {p.historyOpen && (
          <div className="bl-disc-body">
            <TollHistoryChart dirGroup={p.dirGroup} onFocusCorridor={p.onFocusCorridor} />
          </div>
        )}
      </section>
      <section className="bl-disc bl-disc-body">
        <h2 className="bl-sub-title">Road reports</h2>
        {hasRoadReports(p.traffic) ? (
          <>
            <IncidentSummaryCard summary={p.traffic.summary} onSelectIncident={p.onSelectIncident} />
            <button type="button" className="bl-btn" aria-pressed={p.showCameras} onClick={p.onToggleCameras}>
              {p.showCameras ? "Hide traffic cameras" : "Show traffic cameras on the map"}
            </button>
          </>
        ) : (
          <p className="bl-note">
            {p.traffic || p.trafficDown
              ? "Live road reports aren't available right now."
              : "Checking roads…"}
          </p>
        )}
      </section>
    </>
  );
}
