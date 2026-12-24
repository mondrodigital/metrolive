"use client";

import React, { useMemo } from "react";
import { PRESET_PLACES, type CorridorId } from "@/lib/toll-corridors";
import type { CorridorStatus, TollsPayload } from "@/lib/tolls-service";
import type { CommutePayload } from "@/app/api/commute/route";
import type { TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import IncidentSummaryCard from "./IncidentSummaryCard";
import { LINE_META, type LineCode } from "@/lib/types";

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

const CHIP_DEST_IDS = [
  "downtown-dc",
  "tysons",
  "rosslyn",
  "pentagon",
  "dca",
  "reston",
  "alexandria",
];

const LINE_COLORS: Record<LineCode, string> = {
  RD: "#f03e4d",
  OR: "#ff8c1a",
  SV: "#dce4ee",
  BL: "#1e9bff",
  YL: "#ffd426",
  GR: "#16c47f",
};

interface TollsPanelProps {
  tolls: TollsPayload | null;
  traffic: TrafficPayload | null;
  commute: CommutePayload | null;
  commuteLoading: boolean;
  commuteError: string | null;
  fromInput: string;
  toInput: string;
  onFromChange: (v: string) => void;
  onToChange: (v: string) => void;
  onSubmitRoute: (from?: string, to?: string) => void;
  onSwapRoute: () => void;
  dirGroup: "eb-nb" | "wb-sb";
  onDirGroupChange: (d: "eb-nb" | "wb-sb") => void;
  history: TollSnapshot[];
  sparklineLabel: string;
  onFocusCorridor: (corridorId: CorridorId) => void;
  onSelectIncident?: (inc: TrafficIncident) => void;
}

export function TollsPanel({
  tolls,
  traffic,
  commute,
  commuteLoading,
  commuteError,
  fromInput,
  toInput,
  onFromChange,
  onToChange,
  onSubmitRoute,
  onSwapRoute,
  dirGroup,
  onDirGroupChange,
  history,
  sparklineLabel,
  onFocusCorridor,
  onSelectIncident,
}: TollsPanelProps) {
  const quickDests = useMemo(
    () => CHIP_DEST_IDS.map((id) => PRESET_PLACES.find((p) => p.id === id)!).filter(Boolean),
    []
  );

  // Merge server-side Cloudflare KV 24h corridor history with client route snapshots
  const chartSeries = useMemo(() => {
    const kvPoints = tolls?.history || [];
    const primarySeg = commute?.express.segments.find((s) => s.status === "tolling") || commute?.express.segments[0];

    let series: TollSnapshot[] = [];
    let label = sparklineLabel;

    if (kvPoints.length >= 2) {
      const pickVal = (p: NonNullable<TollsPayload["history"]>[number]): number | null => {
        if (primarySeg?.corridorId === "i495") return primarySeg.direction === "NB" ? p.i495NB : p.i495SB;
        if (primarySeg?.corridorId === "i395") return p.i395Price;
        if (primarySeg?.corridorId === "i95") return p.i95Price;
        if (primarySeg?.corridorId === "i66-inside") return primarySeg.direction === "EB" ? p.i66InEB : p.i66InWB;
        return dirGroup === "eb-nb" ? p.i66OutEB : p.i66OutWB;
      };
      series = kvPoints
        .map((p) => ({ ts: p.ts, price: pickVal(p) }))
        .filter((x): x is TollSnapshot => x.price !== null && Number.isFinite(x.price));
      if (primarySeg) {
        label = `${primarySeg.corridorName} ${primarySeg.direction} · 24h`;
      } else {
        label = `I-66 Outside ${dirGroup === "eb-nb" ? "EB" : "WB"} · 24h`;
      }
    }

    if (series.length < 2 && history.length > 0) {
      series = history;
      label = sparklineLabel;
    }

    return { series, label, fromKv: kvPoints.length >= 2 && tolls?.historySource === "cloudflare-kv" };
  }, [tolls, commute, dirGroup, history, sparklineLabel]);

  // Build smooth SVG area + line chart
  const chart = useMemo(() => {
    const ptsArr = chartSeries.series;
    if (ptsArr.length === 0) return null;
    const vals = ptsArr.map((h) => h.price);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(0.5, max - min);
    const W = 252;
    const H = 40;
    const padX = 5;
    const padY = 6;
    const coords = ptsArr.map((h, i) => {
      const x = ptsArr.length === 1 ? W / 2 : padX + (i / (ptsArr.length - 1)) * (W - padX * 2);
      const y = H - padY - ((h.price - min) / span) * (H - padY * 2);
      return { x, y, price: h.price };
    });
    const linePath = coords
      .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(" ");
    const areaPath =
      coords.length >= 2
        ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${H} L${coords[0].x.toFixed(1)},${H} Z`
        : "";
    const last = coords[coords.length - 1];
    let trend: "rising" | "cooling" | "steady" | "tracking" = "tracking";
    if (ptsArr.length >= 3) {
      const prev = ptsArr[ptsArr.length - 2].price;
      const delta = last.price - prev;
      if (delta >= 0.35) trend = "rising";
      else if (delta <= -0.35) trend = "cooling";
      else trend = "steady";
    }
    return {
      linePath,
      areaPath,
      last,
      min,
      max,
      now: last.price,
      count: ptsArr.length,
      trend,
      W,
      H,
    };
  }, [chartSeries]);

  // Determine winner highlight
  const winner: "express" | "free" | "metro" | null = useMemo(() => {
    if (!commute) return null;
    if (commute.express.verdict === "Worth it" || commute.express.verdict === "Free right now") return "express";
    if (commute.metro.etaMin <= commute.freeLanes.etaMin + 6 && commute.metro.fare <= 5) return "metro";
    return "free";
  }, [commute]);

  const verdictClass = (v?: CommutePayload["express"]["verdict"]) => {
    if (v === "Worth it" || v === "Free right now") return "verdict-good";
    if (v === "Borderline") return "verdict-mid";
    if (v === "Skip toll") return "verdict-bad";
    return "verdict-neutral";
  };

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
      {/* Route Form */}
      <form
        className="tolls-form"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmitRoute();
        }}
      >
        <div className="tolls-inputs-wrap">
          <div className="tolls-input-row">
            <span className="tolls-dot from" />
            <input
              className="tolls-input"
              value={fromInput}
              onChange={(e) => onFromChange(e.target.value)}
              placeholder="From (e.g. Fairfax, VA)"
              aria-label="Origin"
            />
          </div>
          <div className="tolls-input-row">
            <span className="tolls-dot to" />
            <input
              className="tolls-input"
              value={toInput}
              onChange={(e) => onToChange(e.target.value)}
              placeholder="Where to?"
              aria-label="Destination"
            />
            <button
              type="submit"
              className="tolls-inline-go"
              disabled={commuteLoading}
              title="Calculate commute"
              aria-label="Calculate commute"
            >
              {commuteLoading ? "···" : "→"}
            </button>
          </div>
          <button
            type="button"
            className="tolls-swap-btn"
            onClick={onSwapRoute}
            title="Swap origin and destination"
            aria-label="Swap origin and destination"
          >
            ⇅
          </button>
        </div>
      </form>

      {/* Single-row scrollable destination chips */}
      <div className="tolls-chips-rail">
        {quickDests.map((p) => {
          const active = toInput.trim().toLowerCase() === p.label.toLowerCase();
          return (
            <button
              key={p.id}
              type="button"
              className={"tolls-chip" + (active ? " active" : "")}
              onClick={() => {
                onToChange(p.label);
                onSubmitRoute(fromInput, p.label);
              }}
            >
              {p.shortLabel}
            </button>
          );
        })}
      </div>

      {commuteError && <div className="tolls-error">{commuteError}</div>}

      {/* Winner-First Comparison Cards */}
      {commute && (
        <div className="commute-compare">
          {/* Express Lanes Card */}
          <div className={"compare-card express" + (winner === "express" ? " recommended" : "")}>
            <div className="compare-head">
              <span className="compare-kicker">
                EXPRESS LANES
                {winner === "express" && <span className="rec-tag">Best</span>}
              </span>
              <span className={"verdict-pill " + verdictClass(commute.express.verdict)}>
                {commute.express.verdict}
                {commute.express.dollarsPerMinSaved !== null &&
                  commute.express.verdict !== "Free right now" &&
                  ` · $${commute.express.dollarsPerMinSaved.toFixed(2)}/m`}
              </span>
            </div>

            <div className="compare-main-row">
              <span className="compare-big-price">
                {commute.express.totalToll === null
                  ? "N/A"
                  : commute.express.totalToll === 0
                  ? "Free"
                  : `$${commute.express.totalToll.toFixed(2)}`}
              </span>
              <span className="compare-eta">{commute.express.etaMin} min</span>
              {commute.express.timeSavedMin > 0 && (
                <span className="compare-saved">−{commute.express.timeSavedMin}m faster</span>
              )}
            </div>

            <div className="compare-sub-metric">
              {commute.express.dollarsPerHourSaved !== null ? (
                <span>≈ ${commute.express.dollarsPerHourSaved}/hr time value</span>
              ) : (
                <span>{commute.express.segments.length ? "No toll required right now" : "Direct route"}</span>
              )}
              <span className="metric-sep">·</span>
              <span>{commute.distanceMiles} mi</span>
            </div>

            {commute.express.segments.length > 0 && (
              <div className="compare-segments">
                {commute.express.segments.map((seg, i) => (
                  <div key={i} className="compare-seg-row">
                    <span
                      className="seg-dot"
                      style={{ background: heatColor(seg.price, seg.status) }}
                    />
                    <span className="seg-text">
                      <strong>
                        {seg.corridorName} {seg.direction}
                      </strong>
                      <span className="seg-route">
                        {" "}
                        {seg.status === "closed"
                          ? `· ${seg.note}`
                          : `· ${seg.entryLabel} → ${seg.exitLabel}`}
                      </span>
                    </span>
                    <span className="seg-price">{formatPrice(seg.price, seg.status)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Free Lanes + Metro Grid */}
          <div className="compare-grid-2">
            <div className={"compare-card mini" + (winner === "free" ? " recommended" : "")}>
              <div className="compare-head">
                <span className="compare-kicker">FREE LANES</span>
                {commute.freeLanes.delaySource === "vdot-incident-adjusted" && (
                  <span className="live-inc-dot" title="VDOT live incident delay included" />
                )}
              </div>
              <div className="compare-mini-val">
                <span className="mini-price">$0</span>
                <span className="mini-eta">{commute.freeLanes.etaMin}m</span>
              </div>
              <div className="compare-mini-note">{commute.freeLanes.delayNote}</div>
            </div>

            <div className={"compare-card mini" + (winner === "metro" ? " recommended" : "")}>
              <div className="compare-head">
                <span className="compare-kicker">METRO</span>
                <span className="mini-eta-top">{commute.metro.etaMin}m</span>
              </div>
              <div className="compare-mini-val">
                <span className="mini-price">${commute.metro.fare.toFixed(2)}</span>
                {commute.metro.nextTrain && (
                  <span className="metro-next-chip">
                    <span
                      className="metro-line-dot"
                      style={{
                        background: LINE_COLORS[commute.metro.nextTrain.line],
                        color: LINE_META[commute.metro.nextTrain.line].text,
                      }}
                    >
                      {commute.metro.nextTrain.line[0]}
                    </span>
                    <span>
                      {commute.metro.nextTrain.minutes === 0
                        ? "Now"
                        : commute.metro.nextTrain.minutes !== null
                        ? `${commute.metro.nextTrain.minutes}m`
                        : "Live"}
                    </span>
                  </span>
                )}
              </div>
              <div className="compare-mini-note">
                {commute.metro.originStation.name} → {commute.metro.destStation.name}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Upgraded Persistent 24h Toll Trend Chart */}
      {chart && (
        <div className="spark-card">
          <div className="spark-head">
            <span className="spark-title">{chartSeries.label}</span>
            <span className={"trend-pill trend-" + chart.trend}>
              {chart.trend === "rising"
                ? "↑ Rising"
                : chart.trend === "cooling"
                ? "↓ Cooling"
                : chart.trend === "steady"
                ? "→ Steady"
                : "Live tracking"}
            </span>
          </div>
          <svg
            className="spark-svg"
            viewBox={`0 0 ${chart.W} ${chart.H}`}
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.34" />
                <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.0" />
              </linearGradient>
            </defs>
            {chart.areaPath && <path d={chart.areaPath} fill="url(#sparkFill)" />}
            {chart.count >= 2 && (
              <path
                d={chart.linePath}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            <circle cx={chart.last.x} cy={chart.last.y} r="3.4" fill="#38bdf8" />
            <circle cx={chart.last.x} cy={chart.last.y} r="6.5" fill="#38bdf8" fillOpacity="0.22" />
          </svg>
          <div className="spark-foot">
            <span>Min ${chart.min.toFixed(2)}</span>
            <span className="spark-now">Now ${chart.now.toFixed(2)}</span>
            <span>Peak ${chart.max.toFixed(2)}</span>
          </div>
        </div>
      )}

      {/* Interactive 4-Corridor Strip + Reversible Direction Indicator */}
      <div className="corridors-strip">
        <div className="corridors-head">
          <span className="corridors-title">Corridors · Tap to focus</span>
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

      {/* Concise Need-to-Know Road Conditions Summary */}
      <IncidentSummaryCard summary={traffic?.summary} onSelectIncident={onSelectIncident} />
    </div>
  );
}
