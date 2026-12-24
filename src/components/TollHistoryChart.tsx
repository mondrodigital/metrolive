"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { CorridorId } from "@/lib/toll-corridors";
import type { TollHistoryAnalyticsPayload } from "@/lib/tolls-service";

const CORRIDOR_TABS: Array<{ id: CorridorId; label: string }> = [
  { id: "i66-inside", label: "I-66 Inside" },
  { id: "i66-outside", label: "I-66 Out" },
  { id: "i495", label: "I-495" },
  { id: "i395", label: "I-395" },
  { id: "i95", label: "I-95" },
];

interface TollHistoryChartProps {
  dirGroup: "eb-nb" | "wb-sb";
  onFocusCorridor?: (id: CorridorId) => void;
}

export default function TollHistoryChart({ dirGroup, onFocusCorridor }: TollHistoryChartProps) {
  const [selectedCorridor, setSelectedCorridor] = useState<CorridorId>("i66-inside");
  const [analytics, setAnalytics] = useState<TollHistoryAnalyticsPayload | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch("/api/tolls/history", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as TollHistoryAnalyticsPayload;
        if (active) setAnalytics(json);
      } catch {
        // keep previous
      }
    };
    void load();
    const id = window.setInterval(load, 60_000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  const corridorKey = `${selectedCorridor}:${dirGroup}`;
  const data = analytics?.corridors?.[corridorKey] ?? null;

  const svg = useMemo(() => {
    if (!data) return null;
    const W = 280;
    const H = 96;
    const padL = 24;
    const padR = 8;
    const padT = 10;
    const padB = 18;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const allPrices = [
      ...data.points.map((p) => p.price),
      ...data.typicalPattern.map((p) => p.price),
      5,
    ];
    const maxY = Math.max(10, Math.ceil(Math.max(...allPrices) / 5) * 5);

    const xOfHour = (hr: number) => padL + (Math.max(0, Math.min(24, hr)) / 24) * plotW;
    const yOfPrice = (price: number) => padT + plotH - (Math.max(0, price) / maxY) * plotH;

    const typicalPath =
      data.typicalPattern.length >= 2
        ? data.typicalPattern
            .map((p, i) => `${i === 0 ? "M" : "L"}${xOfHour(p.hour).toFixed(1)},${yOfPrice(p.price).toFixed(1)}`)
            .join(" ")
        : "";

    const livePts = data.points.map((p) => ({
      ...p,
      x: xOfHour(p.hourDecimal),
      y: yOfPrice(p.price),
    }));

    const liveLinePath =
      livePts.length >= 2
        ? livePts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
        : "";

    const liveAreaPath =
      livePts.length >= 2
        ? `${liveLinePath} L${livePts[livePts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${livePts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
        : "";

    const peakPt =
      data.todayPeakTs !== null
        ? livePts.find((p) => p.ts === data.todayPeakTs) ?? null
        : null;

    return { W, H, padL, padR, padT, padB, plotH, maxY, xOfHour, yOfPrice, typicalPath, livePts, liveLinePath, liveAreaPath, peakPt };
  }, [data]);

  const activeHover = hoveredIdx !== null && svg?.livePts[hoveredIdx] ? svg.livePts[hoveredIdx] : null;

  return (
    <div className="spark-card history-peak-card">
      <div className="spark-head">
        <div>
          <span className="spark-title">Peak &amp; Time-of-Day History</span>
          <div className="hist-sub-meta">
            {analytics?.cronActive ? "5m cron active" : "Live tracking"} ·{" "}
            <strong>{data?.loggedCount ?? 0}</strong> logged live
            {analytics?.daysLogged ? ` · ${analytics.daysLogged}d dataset` : ""}
          </div>
        </div>
        <span className="hist-dir-pill">{data?.dirLabel || (dirGroup === "eb-nb" ? "EB / NB" : "WB / SB")}</span>
      </div>

      {/* Corridor Selector Pills (I-66 Inside prominent first) */}
      <div className="hist-tabs" role="tablist" aria-label="Historical toll corridor">
        {CORRIDOR_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={selectedCorridor === t.id}
            className={"hist-tab" + (selectedCorridor === t.id ? " active" : "")}
            onClick={() => {
              setSelectedCorridor(t.id);
              setHoveredIdx(null);
              onFocusCorridor?.(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Today's Peak vs Current Banner */}
      <div className="hist-peak-strip">
        <div className="hist-stat">
          <span className="hist-stat-lbl">TODAY&apos;S PEAK</span>
          <strong className="hist-stat-val">
            {data?.todayPeakPrice !== null && data?.todayPeakPrice !== undefined
              ? data.todayPeakPrice === 0
                ? "Free ($0.00)"
                : `$${data.todayPeakPrice.toFixed(2)}`
              : "Collecting…"}
          </strong>
          <span className="hist-stat-sub">
            {data?.todayPeakET
              ? data.todayPeakPrice === 0
                ? `Off-peak as of ${data.todayPeakET}`
                : `Peaked at ${data.todayPeakET}`
              : "Waiting for peak window"}
          </span>
        </div>
        <div className="hist-stat right">
          <span className="hist-stat-lbl">CURRENT VS PEAK</span>
          <strong className="hist-stat-val">
            {data?.currentPrice !== null && data?.currentPrice !== undefined
              ? data.currentPrice === 0
                ? "Free"
                : `$${data.currentPrice.toFixed(2)}`
              : "N/A"}
          </strong>
          <span className="hist-stat-sub">
            {data?.currentPrice !== null &&
            data?.currentPrice !== undefined &&
            data?.todayPeakPrice !== null &&
            data?.todayPeakPrice !== undefined
              ? data.todayPeakPrice === 0
                ? "Off-peak free window"
                : data.currentPrice >= data.todayPeakPrice
                ? "At today's peak"
                : `$${(data.todayPeakPrice - data.currentPrice).toFixed(2)} below peak`
              : analytics?.etClock || ""}
          </span>
        </div>
      </div>

      {/* Interactive Time-of-Day SVG Chart */}
      {svg && (
        <div className="hist-chart-wrap">
          {activeHover && (
            <div className="hist-tooltip">
              <strong>{activeHover.etTime}</strong> ·{" "}
              {activeHover.price === 0 ? "Free ($0.00)" : `$${activeHover.price.toFixed(2)}`} (Logged live)
            </div>
          )}
          <svg
            className="hist-svg"
            viewBox={`0 0 ${svg.W} ${svg.H}`}
            onMouseLeave={() => setHoveredIdx(null)}
          >
            <defs>
              <linearGradient id="histLiveFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.34" />
                <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal gridlines + Y labels */}
            {[0, Math.round(svg.maxY / 2), svg.maxY].map((val) => {
              const y = svg.yOfPrice(val);
              return (
                <g key={val}>
                  <line
                    x1={svg.padL}
                    y1={y}
                    x2={svg.W - svg.padR}
                    y2={y}
                    stroke="rgba(148,163,184,0.16)"
                    strokeWidth="0.7"
                  />
                  <text x={svg.padL - 4} y={y + 3} textAnchor="end" fontSize="7.5" fill="rgba(148,163,184,0.75)">
                    ${val}
                  </text>
                </g>
              );
            })}

            {/* X-axis ET hour labels */}
            {[0, 6, 9, 12, 15, 18, 21].map((hr) => {
              const x = svg.xOfHour(hr);
              const lbl = hr === 0 ? "12a" : hr < 12 ? `${hr}a` : hr === 12 ? "12p" : `${hr - 12}p`;
              return (
                <text
                  key={hr}
                  x={x}
                  y={svg.H - 4}
                  textAnchor="middle"
                  fontSize="7.5"
                  fill="rgba(148,163,184,0.7)"
                >
                  {lbl}
                </text>
              );
            })}

            {/* Explicitly labeled Typical rush-hour pattern (dashed reference curve) */}
            {svg.typicalPath && (
              <path
                d={svg.typicalPath}
                fill="none"
                stroke="rgba(245, 158, 11, 0.52)"
                strokeWidth="1.4"
                strokeDasharray="3.5 3"
              />
            )}

            {/* Logged live area & line */}
            {svg.liveAreaPath && <path d={svg.liveAreaPath} fill="url(#histLiveFill)" />}
            {svg.liveLinePath && (
              <path
                d={svg.liveLinePath}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Interactive logged live points */}
            {svg.livePts.map((pt, idx) => (
              <g
                key={pt.ts + "-" + idx}
                style={{ cursor: "pointer" }}
                onMouseEnter={() => setHoveredIdx(idx)}
                onClick={() => setHoveredIdx(idx === hoveredIdx ? null : idx)}
              >
                <circle cx={pt.x} cy={pt.y} r="7" fill="transparent" />
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={hoveredIdx === idx ? 4.2 : 2.6}
                  fill={svg.peakPt && pt.ts === svg.peakPt.ts && pt.price > 0 ? "#f97316" : "#38bdf8"}
                  stroke="#0b1220"
                  strokeWidth="1"
                />
              </g>
            ))}
          </svg>

          {/* Honest Legend */}
          <div className="hist-legend">
            <span className="hist-leg-item">
              <span className="hist-leg-line live" /> Logged live
            </span>
            <span className="hist-leg-item">
              <span className="hist-leg-line typical" /> Typical rush-hour pattern
            </span>
          </div>
        </div>
      )}

      {analytics?.latestMetro && (
        <div className="hist-metro-foot">
          Paired WMATA snapshot: <strong>{analytics.latestMetro.totalTrains}</strong> trains ·{" "}
          <strong>{analytics.latestMetro.alertCount}</strong> alert{analytics.latestMetro.alertCount === 1 ? "" : "s"}
        </div>
      )}
    </div>
  );
}
