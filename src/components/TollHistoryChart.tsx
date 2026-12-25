"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CorridorId } from "@/lib/toll-corridors";
import type { TollHistoryAnalyticsPayload } from "@/lib/tolls-service";

const CORRIDOR_TABS: Array<{ id: CorridorId; label: string; short: string }> = [
  { id: "i66-inside", label: "I-66 Inside", short: "66 In" },
  { id: "i66-outside", label: "I-66 Out", short: "66 Out" },
  { id: "i495", label: "I-495", short: "495" },
  { id: "i395", label: "I-395", short: "395" },
  { id: "i95", label: "I-95", short: "95" },
];

// Corridor baseline travel-time profiles for estimated corridor drive time & minutes saved
const CORRIDOR_TIME_PROFILE: Record<
  CorridorId,
  { baseExpressMin: number; baseFreeMin: number; maxCongestionAddMin: number; typicalMaxToll: number }
> = {
  "i66-inside": { baseExpressMin: 11, baseFreeMin: 13, maxCongestionAddMin: 23, typicalMaxToll: 28 },
  "i66-outside": { baseExpressMin: 21, baseFreeMin: 24, maxCongestionAddMin: 25, typicalMaxToll: 18 },
  i495: { baseExpressMin: 14, baseFreeMin: 17, maxCongestionAddMin: 21, typicalMaxToll: 21 },
  i395: { baseExpressMin: 9, baseFreeMin: 11, maxCongestionAddMin: 17, typicalMaxToll: 16 },
  i95: { baseExpressMin: 27, baseFreeMin: 31, maxCongestionAddMin: 32, typicalMaxToll: 32 },
};

function formatHourET(hourDecimal: number): string {
  const clamped = Math.max(0, Math.min(23.99, hourDecimal));
  const totalMin = Math.round(clamped * 60);
  const h24 = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm} ET`;
}

function interpolateTypical(pattern: Array<{ hour: number; price: number }>, hr: number): number | null {
  if (!pattern.length) return null;
  if (hr <= pattern[0].hour) return pattern[0].price;
  if (hr >= pattern[pattern.length - 1].hour) return pattern[pattern.length - 1].price;
  for (let i = 0; i < pattern.length - 1; i++) {
    const a = pattern[i];
    const b = pattern[i + 1];
    if (hr >= a.hour && hr <= b.hour) {
      const t = b.hour === a.hour ? 0 : (hr - a.hour) / (b.hour - a.hour);
      return Number((a.price + t * (b.price - a.price)).toFixed(2));
    }
  }
  return pattern[pattern.length - 1].price;
}

interface TollHistoryChartProps {
  dirGroup: "eb-nb" | "wb-sb";
  onFocusCorridor?: (id: CorridorId) => void;
  /** Start collapsed for glanceable UI; default false for backwards compat */
  defaultCollapsed?: boolean;
}

export default function TollHistoryChart({ dirGroup, onFocusCorridor, defaultCollapsed = false }: TollHistoryChartProps) {
  const [selectedCorridor, setSelectedCorridor] = useState<CorridorId>("i66-inside");
  const [analytics, setAnalytics] = useState<TollHistoryAnalyticsPayload | null>(null);
  const [scrubHour, setScrubHour] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isExpanded, setIsExpanded] = useState(!defaultCollapsed);
  const svgRef = useRef<SVGSVGElement | null>(null);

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
    const H = 100;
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

    return { W, H, padL, padR, padT, padB, plotW, plotH, maxY, xOfHour, yOfPrice, typicalPath, livePts, liveLinePath, liveAreaPath, peakPt };
  }, [data]);

  const updateScrubFromClientX = useCallback(
    (clientX: number) => {
      if (!svg || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const relX = ((clientX - rect.left) / rect.width) * svg.W;
      const clampedX = Math.max(svg.padL, Math.min(svg.W - svg.padR, relX));
      const rawHour = ((clampedX - svg.padL) / svg.plotW) * 24;
      // Snap to nearest 15-min bucket (0.25 hr) for crisp scrubbing
      const snapped = Math.round(rawHour * 4) / 4;
      setScrubHour(Math.max(0, Math.min(23.75, snapped)));
    },
    [svg]
  );

  const scrubInfo = useMemo(() => {
    if (scrubHour === null || !svg || !data) return null;
    // Check if there is a logged live sample within 25 minutes of scrubbed hour
    let nearestLive: (typeof svg.livePts)[number] | null = null;
    let bestDiff = 0.42;
    for (const pt of svg.livePts) {
      const diff = Math.abs(pt.hourDecimal - scrubHour);
      if (diff < bestDiff) {
        bestDiff = diff;
        nearestLive = pt;
      }
    }
    const displayHour = nearestLive ? nearestLive.hourDecimal : scrubHour;
    const typicalPrice = interpolateTypical(data.typicalPattern, displayHour);
    const livePrice = nearestLive ? nearestLive.price : null;
    const effectivePrice = livePrice !== null ? livePrice : typicalPrice ?? 0;

    // Estimate corridor express vs. free-lane travel time & minutes saved
    const prof = CORRIDOR_TIME_PROFILE[selectedCorridor];
    const congestion = Math.min(1, Math.max(0, effectivePrice / prof.typicalMaxToll));
    const estExpressMin = Math.round(prof.baseExpressMin + congestion * 3);
    const estFreeMin = Math.round(prof.baseFreeMin + congestion * prof.maxCongestionAddMin);
    const estSavedMin = Math.max(0, estFreeMin - estExpressMin);

    return {
      hour: displayHour,
      timeLabel: nearestLive ? nearestLive.etTime : formatHourET(displayHour),
      x: svg.xOfHour(displayHour),
      livePrice,
      liveY: livePrice !== null ? svg.yOfPrice(livePrice) : null,
      typicalPrice,
      typicalY: typicalPrice !== null ? svg.yOfPrice(typicalPrice) : null,
      estExpressMin,
      estFreeMin,
      estSavedMin,
    };
  }, [scrubHour, svg, data, selectedCorridor]);

  const glanceSummary = useMemo(() => {
    if (!data) return null;
    const peak = data.todayPeakPrice !== null && data.todayPeakPrice !== undefined
      ? data.todayPeakPrice === 0 ? "Free" : `$${data.todayPeakPrice.toFixed(2)}`
      : null;
    const current = data.currentPrice !== null && data.currentPrice !== undefined
      ? data.currentPrice === 0 ? "Free" : `$${data.currentPrice.toFixed(2)}`
      : null;
    return { peak, current };
  }, [data]);

  return (
    <div className={"spark-card history-peak-card" + (isExpanded ? " is-expanded" : " is-collapsed")}>
      <button
        type="button"
        className="hist-glance-header"
        onClick={() => setIsExpanded((v) => !v)}
        aria-expanded={isExpanded}
      >
        <div className="hist-glance-left">
          <span className="spark-title">Peak &amp; Time-of-Day History</span>
          {!isExpanded && glanceSummary && (
            <span className="hist-glance-summary">
              {glanceSummary.peak && <span className="hist-glance-pill">Peak {glanceSummary.peak}</span>}
              {glanceSummary.current && <span className="hist-glance-pill">Now {glanceSummary.current}</span>}
            </span>
          )}
        </div>
        <div className="hist-glance-right">
          {isExpanded && (
            <span className="hist-dir-pill">{data?.dirLabel || (dirGroup === "eb-nb" ? "EB / NB" : "WB / SB")}</span>
          )}
          <span className={"hist-expand-chev" + (isExpanded ? " open" : "")}>▾</span>
        </div>
      </button>

      {isExpanded && (
        <>
          <div className="hist-sub-meta">
            {analytics?.cronActive ? "Updated every 5 min" : "Live tracking"} ·{" "}
            <strong>{data?.loggedCount ?? 0}</strong> live readings
            {analytics?.daysLogged ? ` · ${analytics.daysLogged}-day history` : ""}
          </div>

          {/* Corridor Selector Pills — responsive labels */}
          <div className="hist-tabs" role="tablist" aria-label="Historical toll corridor">
            {CORRIDOR_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selectedCorridor === t.id}
                className={"hist-tab" + (selectedCorridor === t.id ? " active" : "")}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedCorridor(t.id);
                  setScrubHour(null);
                  onFocusCorridor?.(t.id);
                }}
              >
                <span className="hist-tab-full">{t.label}</span>
                <span className="hist-tab-short">{t.short}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {isExpanded && (
        <>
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
        </>
      )}

      {/* Live Scrub Readout Bar (never clipped on narrow 390px screens) */}
      {isExpanded && svg && (
        <div className="hist-chart-wrap">
          <div className={"hist-scrub-bar" + (scrubInfo ? " active" : "")} aria-live="polite">
            {scrubInfo ? (
              <>
                <div className="hist-scrub-top">
                  <strong className="hist-scrub-time">{scrubInfo.timeLabel}</strong>
                  <div className="hist-scrub-prices">
                    {scrubInfo.livePrice !== null && (
                      <span className="hist-scrub-pill live">
                        Live {scrubInfo.livePrice === 0 ? "Free ($0)" : `$${scrubInfo.livePrice.toFixed(2)}`}
                      </span>
                    )}
                    {scrubInfo.typicalPrice !== null && (
                      <span className="hist-scrub-pill typical">
                        Typical {scrubInfo.typicalPrice === 0 ? "$0" : `$${scrubInfo.typicalPrice.toFixed(2)}`}
                      </span>
                    )}
                    <button
                      type="button"
                      className="hist-scrub-clear"
                      onClick={() => setScrubHour(null)}
                      aria-label="Clear chart scrub"
                      title="Clear selection"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <div className="hist-scrub-mins">
                  {scrubInfo.estSavedMin > 2 ? (
                    <>
                      <strong>~{scrubInfo.estSavedMin} min saved</strong> · Est. ~{scrubInfo.estExpressMin}m express vs ~{scrubInfo.estFreeMin}m free
                    </>
                  ) : (
                    <>
                      <strong>Free-flow</strong> · Est. ~{scrubInfo.estExpressMin}m corridor time (~{scrubInfo.estFreeMin}m free lanes)
                    </>
                  )}
                </div>
              </>
            ) : (
              <div className="hist-scrub-hint">
                Hold &amp; drag chart to inspect hours, cost &amp; minutes
              </div>
            )}
          </div>

          <svg
            ref={svgRef}
            className={"hist-svg hist-svg-scrub" + (isDragging ? " dragging" : "")}
            viewBox={`0 0 ${svg.W} ${svg.H}`}
            style={{ touchAction: "none" }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId);
              setIsDragging(true);
              updateScrubFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (e.pointerType === "mouse" || isDragging) {
                updateScrubFromClientX(e.clientX);
              }
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                e.currentTarget.releasePointerCapture?.(e.pointerId);
              }
              setIsDragging(false);
            }}
            onPointerCancel={() => setIsDragging(false)}
            onTouchStart={(e) => {
              if (e.touches[0]) {
                setIsDragging(true);
                updateScrubFromClientX(e.touches[0].clientX);
              }
            }}
            onTouchMove={(e) => {
              if (e.touches[0]) {
                updateScrubFromClientX(e.touches[0].clientX);
              }
            }}
            onTouchEnd={() => setIsDragging(false)}
            onMouseLeave={() => {
              if (!isDragging) setScrubHour(null);
            }}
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

            {/* Typical rush-hour pattern (dashed reference curve) */}
            {svg.typicalPath && (
              <path
                d={svg.typicalPath}
                fill="none"
                stroke="rgba(245, 158, 11, 0.56)"
                strokeWidth="1.5"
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

            {/* Logged live points */}
            {svg.livePts.map((pt, idx) => (
              <circle
                key={pt.ts + "-" + idx}
                cx={pt.x}
                cy={pt.y}
                r={svg.peakPt && pt.ts === svg.peakPt.ts && pt.price > 0 ? 3.2 : 2.3}
                fill={svg.peakPt && pt.ts === svg.peakPt.ts && pt.price > 0 ? "#f97316" : "#38bdf8"}
                stroke="#0b1220"
                strokeWidth="1"
              />
            ))}

            {/* Vertical Crosshair + Glowing Active Dots while Scrubbing */}
            {scrubInfo && (
              <g className="hist-crosshair" pointerEvents="none">
                <line
                  x1={scrubInfo.x}
                  y1={svg.padT}
                  x2={scrubInfo.x}
                  y2={svg.padT + svg.plotH}
                  stroke="#f8fafc"
                  strokeOpacity="0.72"
                  strokeWidth="1.1"
                  strokeDasharray="2.5 2"
                />
                {scrubInfo.typicalY !== null && (
                  <>
                    <circle cx={scrubInfo.x} cy={scrubInfo.typicalY} r="6.5" fill="rgba(245,158,11,0.28)" />
                    <circle cx={scrubInfo.x} cy={scrubInfo.typicalY} r="3.4" fill="#f59e0b" stroke="#0b1220" strokeWidth="1.2" />
                  </>
                )}
                {scrubInfo.liveY !== null && (
                  <>
                    <circle cx={scrubInfo.x} cy={scrubInfo.liveY} r="7.5" fill="rgba(56,189,248,0.34)" />
                    <circle cx={scrubInfo.x} cy={scrubInfo.liveY} r="4.0" fill="#38bdf8" stroke="#ffffff" strokeWidth="1.4" />
                  </>
                )}
              </g>
            )}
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

      {isExpanded && analytics?.latestMetro && (
        <div className="hist-metro-foot">
          Paired WMATA snapshot: <strong>{analytics.latestMetro.totalTrains}</strong> trains ·{" "}
          <strong>{analytics.latestMetro.alertCount}</strong> alert{analytics.latestMetro.alertCount === 1 ? "" : "s"}
        </div>
      )}
    </div>
  );
}
