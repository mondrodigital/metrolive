"use client";

import { useState } from "react";
import type { IncidentSummary, TrafficIncident } from "@/lib/traffic-service";

interface IncidentSummaryCardProps {
  summary: IncidentSummary | undefined;
  onSelectIncident?: (inc: TrafficIncident) => void;
  /** Compare mode: render as one sleek single-line bar that expands on tap. */
  compactCollapsible?: boolean;
}

export default function IncidentSummaryCard({
  summary,
  onSelectIncident,
  compactCollapsible = false,
}: IncidentSummaryCardProps) {
  const [showMinor, setShowMinor] = useState(false);
  const [expanded, setExpanded] = useState(false);

  if (!summary) return null;

  const majorCorridors = summary.corridors.filter((c) => c.highCount > 0).map((c) => c.corridor);
  const minorCount = summary.minorCount ?? summary.minorIncidents.length;
  let barText: string;
  if (summary.highImpactCount > 0) {
    const corr = majorCorridors.length > 0 ? ` (${majorCorridors.slice(0, 3).join(", ")})` : "";
    barText = `${summary.highImpactCount} major delay${summary.highImpactCount > 1 ? "s" : ""}${corr}`;
    if (minorCount > 0) barText += ` · ${minorCount} minor`;
  } else if (minorCount > 0) {
    barText = `Roads clear · ${minorCount} minor advisor${minorCount > 1 ? "ies" : "y"}`;
  } else {
    barText = "Roads clear";
  }
  const hasMajor = summary.highImpactCount > 0;

  const body = (
    <>
      {!compactCollapsible && (
        <div className="inc-summary-head">
          <span className="inc-summary-kicker">ROAD CONDITIONS</span>
          <span className={"inc-summary-badge " + (hasMajor ? "has-major" : "all-clear")}>
            {hasMajor
              ? `${summary.highImpactCount} Key Alert${summary.highImpactCount > 1 ? "s" : ""}`
              : "Corridors Clear"}
          </span>
        </div>
      )}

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
    </>
  );

  if (!compactCollapsible) {
    return <div className="inc-summary-card">{body}</div>;
  }

  return (
    <div className={"inc-summary-card inc-compact" + (expanded ? " is-open" : "")}>
      <button
        type="button"
        className="inc-compact-bar"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <div className="inc-compact-top">
          <span className="inc-compact-left">
            <span className="inc-compact-title">Road Conditions</span>
            <span className={"inc-compact-badge " + (hasMajor ? "warn" : "ok")}>
              {hasMajor ? `${summary.highImpactCount} Key Alert${summary.highImpactCount > 1 ? "s" : ""}` : "Clear"}
            </span>
          </span>
          <span className="inc-compact-right">
            <span className="cv-chev" aria-hidden="true">▾</span>
          </span>
        </div>
        {!expanded && (
          <span className="inc-compact-summary">{barText}</span>
        )}
      </button>
      <div className="cv-opt-detail" aria-hidden={!expanded}>
        <div className="cv-opt-detail-inner inc-compact-body">{body}</div>
      </div>
    </div>
  );
}
