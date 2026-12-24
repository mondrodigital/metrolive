"use client";

import { useState } from "react";
import type { IncidentSummary, TrafficIncident } from "@/lib/traffic-service";

interface IncidentSummaryCardProps {
  summary: IncidentSummary | undefined;
  onSelectIncident?: (inc: TrafficIncident) => void;
}

export default function IncidentSummaryCard({
  summary,
  onSelectIncident,
}: IncidentSummaryCardProps) {
  const [showMinor, setShowMinor] = useState(false);

  if (!summary) return null;

  return (
    <div className="inc-summary-card">
      <div className="inc-summary-head">
        <span className="inc-summary-kicker">ROAD CONDITIONS</span>
        <span
          className={
            "inc-summary-badge " +
            (summary.highImpactCount > 0 ? "has-major" : "all-clear")
          }
        >
          {summary.highImpactCount > 0
            ? `${summary.highImpactCount} Key Alert${summary.highImpactCount > 1 ? "s" : ""}`
            : "Corridors Clear"}
        </span>
      </div>

      <div className="inc-summary-headline">{summary.headline}</div>

      <div className="inc-corridor-chips">
        {summary.corridors.map((c) => (
          <span key={c.corridor} className={"inc-corr-chip status-" + c.status}>
            <span className="inc-corr-dot" />
            <span>{c.corridor}</span>
            {c.highCount > 0 && <strong className="inc-corr-cnt">{c.highCount}</strong>}
          </span>
        ))}
      </div>

      {summary.topIncidents.length > 0 ? (
        <div className="inc-top-list">
          {summary.topIncidents.map((inc) => (
            <button
              key={inc.id}
              type="button"
              className="inc-item-btn"
              onClick={() => onSelectIncident?.(inc)}
            >
              <span className={"inc-sev-pill sev-" + inc.severity}>
                {inc.severity === "major" ? "MAJOR" : inc.severity === "workzone" ? "WORK" : "DELAY"}
              </span>
              <span className="inc-item-body">
                <span className="inc-item-route">
                  {inc.route}
                  {inc.mileMarker ? ` · MM ${inc.mileMarker}` : ""}
                </span>
                <span className="inc-item-impact">{inc.shortImpact}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="inc-clear-note">
          No major crashes or travel-lane closures on I-66, I-495, I-395, or I-95.
        </div>
      )}

      {summary.minorIncidents.length > 0 && (
        <div className="inc-minor-wrap">
          <button
            type="button"
            className="inc-minor-toggle"
            onClick={() => setShowMinor((v) => !v)}
          >
            <span>
              {showMinor ? "Hide" : "Show all"} minor incidents ({summary.minorIncidents.length})
            </span>
            <span>{showMinor ? "▴" : "▾"}</span>
          </button>

          {showMinor && (
            <div className="inc-minor-list">
              {summary.minorIncidents.map((inc) => (
                <button
                  key={inc.id}
                  type="button"
                  className="inc-item-btn is-minor"
                  onClick={() => onSelectIncident?.(inc)}
                >
                  <span className={"inc-sev-pill sev-" + inc.severity}>
                    {inc.severity === "workzone" ? "WORK" : "MINOR"}
                  </span>
                  <span className="inc-item-body">
                    <span className="inc-item-route">
                      {inc.route}
                      {inc.mileMarker ? ` · MM ${inc.mileMarker}` : ""}
                    </span>
                    <span className="inc-item-impact">{inc.shortImpact}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
