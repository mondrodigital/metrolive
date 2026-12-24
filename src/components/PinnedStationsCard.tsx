"use client";

import { LINE_META, type LineCode, type Prediction, type Station } from "@/lib/types";

const LINE_COLORS: Record<LineCode, string> = {
  RD: "#ff243c",
  OR: "#ff9b1a",
  SV: "#b8c2cc",
  BL: "#00b0ff",
  YL: "#ffd60a",
  GR: "#00c864",
};

const BUFFER_OPTIONS = [5, 8, 10, 15] as const;

interface PinnedStationsCardProps {
  pinnedStations: Station[];
  predictionsByStation: Record<string, Prediction[]>;
  leaveBufferMin: number;
  onChangeBuffer: (min: number) => void;
  onSelectStation: (station: Station) => void;
  onUnpinStation: (code: string) => void;
  onQuickPin: (code: string) => void;
  onClose?: () => void;
}

export default function PinnedStationsCard({
  pinnedStations,
  predictionsByStation,
  leaveBufferMin,
  onChangeBuffer,
  onSelectStation,
  onUnpinStation,
  onQuickPin,
  onClose,
}: PinnedStationsCardProps) {
  return (
    <div className="pinned-card">
      <div className="pinned-head">
        <div>
          <div className="pinned-kicker">HOME STATIONS · LEAVE NOW</div>
          <div className="pinned-sub">Walk/drive buffer to platform</div>
        </div>
        {onClose && (
          <button
            type="button"
            className="tp-icon-btn"
            aria-label="Close pinned stations"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>

      <div className="buffer-row" role="group" aria-label="Leave buffer minutes">
        <span className="buffer-label">Buffer</span>
        <div className="buffer-pills">
          {BUFFER_OPTIONS.map((m) => (
            <button
              key={m}
              type="button"
              className={"buffer-pill" + (leaveBufferMin === m ? " active" : "")}
              onClick={() => onChangeBuffer(m)}
            >
              {m}m
            </button>
          ))}
        </div>
      </div>

      {pinnedStations.length === 0 ? (
        <div className="pinned-empty">
          <p className="pinned-empty-text">
            Pin up to 2 home stations for instant live next-train countdowns and &ldquo;Leave in X min&rdquo; timing.
          </p>
          <div className="pinned-quick-row">
            <button type="button" className="tolls-chip" onClick={() => onQuickPin("K08")}>
              + Pin Vienna/Fairfax
            </button>
            <button type="button" className="tolls-chip" onClick={() => onQuickPin("C05")}>
              + Pin Rosslyn
            </button>
          </div>
        </div>
      ) : (
        <div className="pinned-list">
          {pinnedStations.map((st) => {
            const preds = (predictionsByStation[st.code] || []).filter(
              (p) => p.minutes !== null
            );
            const catchable = preds.find(
              (p) => p.minutes !== null && p.minutes >= leaveBufferMin
            );
            const leaveIn =
              catchable && catchable.minutes !== null
                ? catchable.minutes - leaveBufferMin
                : null;

            return (
              <div key={st.code} className="pinned-st-block">
                <div className="pinned-st-head">
                  <button
                    type="button"
                    className="pinned-st-name-btn"
                    onClick={() => onSelectStation(st)}
                  >
                    <span className="pinned-st-name">{st.name}</span>
                    <span className="station-marker-badges">
                      {st.lineCodes.map((c) => (
                        <span
                          key={c}
                          className="mini-badge"
                          style={{
                            background: LINE_COLORS[c],
                            color: LINE_META[c].text,
                          }}
                        >
                          {c[0]}
                        </span>
                      ))}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="pinned-unpin-btn"
                    title="Unpin station"
                    onClick={() => onUnpinStation(st.code)}
                  >
                    ×
                  </button>
                </div>

                {leaveIn !== null && catchable ? (
                  <div className={"leave-banner" + (leaveIn <= 2 ? " urgent" : "")}>
                    <span className="leave-label">
                      {leaveIn <= 0 ? "Leave now!" : `Leave in ${leaveIn} min`}
                    </span>
                    <span className="leave-meta">
                      for {catchable.destination} ({catchable.minutes}m train)
                    </span>
                  </div>
                ) : (
                  <div className="leave-banner subtle">
                    <span className="leave-label">Checking next catchable train…</span>
                  </div>
                )}

                <div className="pinned-preds">
                  {preds.length === 0 ? (
                    <div className="pinned-no-pred">Live predictions loading…</div>
                  ) : (
                    preds.slice(0, 4).map((p, idx) => (
                      <div key={idx} className="pinned-pred-row">
                        <span className="pinned-pred-left">
                          <span
                            className="mini-badge"
                            style={{
                              background: LINE_COLORS[p.line],
                              color: LINE_META[p.line].text,
                            }}
                          >
                            {p.line[0]}
                          </span>
                          <span className="pinned-pred-dest">{p.destination}</span>
                        </span>
                        <span className="pinned-pred-min">
                          {p.minutes === 0 ? "ARR" : `${p.minutes}m`}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
