"use client";

import { VIVID_LINE_COLOR } from "@/lib/train-model";
import { LINE_META, type Prediction, type ServiceAlert, type Station } from "@/lib/types";
import PinnedStationsCard from "./PinnedStationsCard";

interface MetroDetailProps {
  live: boolean;
  trainCount: number;
  ageSec: number;
  alerts: ServiceAlert[];
  pinnedStations: Station[];
  predictionsByStation: Record<string, Prediction[]>;
  leaveBufferMin: number;
  onChangeBuffer: (min: number) => void;
  onSelectStation: (s: Station) => void;
  onTogglePin: (code: string) => void;
  onFindStation: () => void;
}

export default function MetroDetail(p: MetroDetailProps) {
  return (
    <div className="bl-metro">
      {p.alerts.slice(0, 5).map((a) => (
        <div key={a.id} className="bl-alert">
          <span className="station-marker-badges">
            {a.lines.map((l) => (
              <span
                key={l}
                className="mini-badge"
                style={{ background: VIVID_LINE_COLOR[l], color: LINE_META[l].text }}
              >
                {LINE_META[l].name[0]}
              </span>
            ))}
          </span>
          <p>{a.description}</p>
        </div>
      ))}
      <PinnedStationsCard
        pinnedStations={p.pinnedStations}
        predictionsByStation={p.predictionsByStation}
        leaveBufferMin={p.leaveBufferMin}
        onChangeBuffer={p.onChangeBuffer}
        onSelectStation={p.onSelectStation}
        onUnpinStation={p.onTogglePin}
        onQuickPin={p.onTogglePin}
      />
      <button type="button" className="bl-btn" onClick={p.onFindStation}>
        Find a station or train
      </button>
      <p className="bl-note">
        {p.live
          ? `${p.trainCount} trains running, updated ${p.ageSec} sec ago`
          : "Live train positions aren't available right now, so the map shows simulated trains."}
      </p>
    </div>
  );
}
