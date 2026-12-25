"use client";

import React, { useMemo } from "react";
import type { CorridorId } from "@/lib/toll-corridors";
import type { CorridorStatus, TollsPayload } from "@/lib/tolls-service";
import type { TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import IncidentSummaryCard from "./IncidentSummaryCard";
import TollHistoryChart from "./TollHistoryChart";

export interface TollSnapshot {
  ts: number;
  price: number;
}

export function heatColor(price: number | null, status: CorridorStatus): string {
  if (status === "unavailable" || status === "closed" || price === null) return "#64748b";
  if (status === "free-off-peak" || price <= 3) return "#10b981";
  if (price <= 10) return "#f59e0b";
  if (price <= 20) return "#f97316";
  return "#ef4444";
}

export function formatPrice(price: number | null, status: CorridorStatus): string {
  if (status === "unavailable") return "N/A";
  if (status === "closed") return "Closed";
  if (status === "free-off-peak" || price === 0) return "Free";
  if (price === null) return "N/A";
  return `$${price.toFixed(2)}`;
}

interface TollsPanelProps {
  tolls: TollsPayload | null;
  traffic: TrafficPayload | null;
  dirGroup: "eb-nb" | "wb-sb";
  onDirGroupChange: (d: "eb-nb" | "wb-sb") => void;
  onFocusCorridor: (corridorId: CorridorId) => void;
  onSelectIncident?: (inc: TrafficIncident) => void;
}

export function TollsPanel({
  tolls,
  traffic,
  dirGroup,
  onDirGroupChange,
  onFocusCorridor,
  onSelectIncident,
}: TollsPanelProps) {
  // Build 4-corridor summary cards (I-66 Out, I-66 In, I-495, I-95/395)
  const corridorCards = useMemo(() => {
    if (!tolls) return [];
    const c66Out = tolls.corridors.find((c) => c.id === "i66-outside");
    const c66In = tolls.corridors.find((c) => c.id === "i66-inside");
    const c495 = tolls.corridors.find((c) => c.id === "i495");
    const c395 = tolls.corridors.find((c) => c.id === "i395");
    const c95 = tolls.corridors.find((c) => c.id === "i95");

    const out: Array<{
      id: CorridorId;
      name: string;
      sub: string;
      price: number | null;
      status: CorridorStatus;
      badge?: string;
    }> = [];

    if (c66Out) {
      const d = dirGroup === "eb-nb" ? c66Out.ebOrNb : c66Out.wbOrSb;
      out.push({
        id: "i66-outside",
        name: "I-66 Out",
        sub: d.code,
        price: d.headlinePrice,
        status: d.status,
      });
    }
    if (c66In) {
      const d = dirGroup === "eb-nb" ? c66In.ebOrNb : c66In.wbOrSb;
      out.push({
        id: "i66-inside",
        name: "I-66 In",
        sub: d.code,
        price: d.headlinePrice,
        status: d.status,
      });
    }
    if (c495) {
      const d = dirGroup === "eb-nb" ? c495.ebOrNb : c495.wbOrSb;
      out.push({
        id: "i495",
        name: "I-495",
        sub: d.code,
        price: d.headlinePrice,
        status: d.status,
      });
    }
    if (c395 || c95) {
      const revDir = tolls.reversibleStatus?.direction || "SB";
      const active395 = c395 ? (revDir === "NB" ? c395.ebOrNb : c395.wbOrSb) : null;
      out.push({
        id: "i395",
        name: "I-95/395",
        sub: tolls.reversibleStatus?.shortLabel || revDir,
        price: active395?.headlinePrice ?? null,
        status: active395?.status ?? "closed",
        badge: revDir === "NB" ? "NB ↑" : revDir === "SB" ? "SB ↓" : "REV",
      });
    }
    return out;
  }, [tolls, dirGroup]);

  return (
    <div className="tolls-panel">
      {/* Interactive 4-Corridor Strip + Reversible Direction Indicator */}
      <div className="corridors-strip">
        <div className="corridors-head">
          <span className="corridors-title">Live Corridors · Tap to focus</span>
          <div className="dir-toggle">
            <button
              type="button"
              className={"dir-btn" + (dirGroup === "eb-nb" ? " active" : "")}
              onClick={() => onDirGroupChange("eb-nb")}
            >
              EB / NB
            </button>
            <button
              type="button"
              className={"dir-btn" + (dirGroup === "wb-sb" ? " active" : "")}
              onClick={() => onDirGroupChange("wb-sb")}
            >
              WB / SB
            </button>
          </div>
        </div>

        <div className="corridor-grid-4">
          {corridorCards.map((c) => {
            const color = heatColor(c.price, c.status);
            return (
              <button
                key={c.id}
                type="button"
                className="corridor-tile"
                onClick={() => onFocusCorridor(c.id)}
              >
                <div className="corridor-tile-top">
                  <span className="corr-dot" style={{ background: color }} />
                  <span className="corridor-tile-name">{c.name}</span>
                  {c.badge ? (
                    <span className="rev-badge">{c.badge}</span>
                  ) : (
                    <span className="corridor-tile-dir">{c.sub}</span>
                  )}
                </div>
                <div className="corridor-tile-price" style={{ color }}>
                  {formatPrice(c.price, c.status)}
                </div>
              </button>
            );
          })}
        </div>

        {tolls?.reversibleStatus && (
          <div className="reversible-bar">
            <span className="rev-pulse" />
            <span>{tolls.reversibleStatus.label}</span>
            {traffic && (
              <span className="traffic-micro-meta">
                · {traffic.counts.cameras} cams · {traffic.counts.incidents} inc
              </span>
            )}
          </div>
        )}
      </div>

      {/* Historical Peak & Time-of-Day Analytics (I-66 Inside + All Corridors) */}
      <TollHistoryChart dirGroup={dirGroup} onFocusCorridor={onFocusCorridor} defaultCollapsed />

      {/* Concise Need-to-Know Road Conditions Summary */}
      <IncidentSummaryCard summary={traffic?.summary} onSelectIncident={onSelectIncident} compactCollapsible />
    </div>
  );
}
