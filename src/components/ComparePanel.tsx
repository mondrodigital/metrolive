"use client";

import type { CommutePayload } from "@/app/api/commute/route";
import type { TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import { LINE_META, type LineCode } from "@/lib/types";
import IncidentSummaryCard from "./IncidentSummaryCard";

const LINE_COLORS: Record<LineCode, string> = {
  RD: "#ff243c",
  OR: "#ff9b1a",
  SV: "#b8c2cc",
  BL: "#00b0ff",
  YL: "#ffd60a",
  GR: "#00c864",
};

export interface CommutePreset {
  id: string;
  label: string;
  from: string;
  to: string;
}

export const COMMUTE_PRESETS: CommutePreset[] = [
  { id: "vienna-mc", label: "Vienna → Metro Ctr", from: "Vienna/Fairfax, VA", to: "Metro Center, DC" },
  { id: "fairfax-rosslyn", label: "Fairfax → Rosslyn", from: "Fairfax, VA", to: "Rosslyn, VA" },
  { id: "tysons-mc", label: "Tysons → Metro Ctr", from: "Tysons, VA", to: "Metro Center, DC" },
  { id: "reston-fw", label: "Reston → Farragut W", from: "Reston, VA", to: "Farragut West, DC" },
];

interface ComparePanelProps {
  commute: CommutePayload | null;
  commuteLoading: boolean;
  commuteError: string | null;
  traffic: TrafficPayload | null;
  fromInput: string;
  toInput: string;
  onFromChange: (v: string) => void;
  onToChange: (v: string) => void;
  onSubmitRoute: (from?: string, to?: string) => void;
  onSwapRoute: () => void;
  onShareCommute: () => void;
  onSelectIncident?: (inc: TrafficIncident) => void;
}

export default function ComparePanel({
  commute,
  commuteLoading,
  commuteError,
  traffic,
  fromInput,
  toInput,
  onFromChange,
  onToChange,
  onSubmitRoute,
  onSwapRoute,
  onShareCommute,
  onSelectIncident,
}: ComparePanelProps) {
  const driveFastestMin = commute
    ? Math.min(commute.express.etaMin, commute.freeLanes.etaMin)
    : null;
  const driveToll = commute?.express.totalToll ?? 0;
  const metroMin = commute?.metro.etaMin ?? null;
  const metroTotalCost = commute
    ? commute.metro.totalCost ?? Number((commute.metro.fare + (commute.metro.parkingFee || 0)).toFixed(2))
    : null;

  const fastestWinner =
    driveFastestMin !== null && metroMin !== null
      ? driveFastestMin <= metroMin
        ? "drive"
        : "metro"
      : null;

  const cheapestWinner =
    commute && metroTotalCost !== null
      ? driveToll > 0 && metroTotalCost <= driveToll
        ? "metro"
        : "drive-free"
      : null;

  let overallWinner: "metro" | "express" | "free" | null = null;
  let overallReason = "";
  if (commute && metroMin !== null && metroTotalCost !== null) {
    const expressTime = commute.express.etaMin;
    const freeTime = commute.freeLanes.etaMin;
    const toll = commute.express.totalToll ?? 0;
    const metroFasterOrClose = metroMin <= expressTime + 8;

    if (metroFasterOrClose && (toll >= 6 || commute.metro.driveParkingNote.includes("DC garage"))) {
      overallWinner = "metro";
      overallReason =
        metroMin <= expressTime
          ? `Metro is ${expressTime - metroMin}m faster & skips $${toll.toFixed(2)} toll + parking`
          : `Within ${metroMin - expressTime}m of driving & saves $${toll.toFixed(2)} toll + DC parking`;
    } else if (commute.express.verdict === "Worth it" || commute.express.verdict === "Free right now") {
      overallWinner = "express";
      overallReason =
        toll === 0
          ? `Express Lanes are free & ${Math.max(0, metroMin - expressTime)}m faster than Metro`
          : `Saves ${commute.express.timeSavedMin}m vs free lanes for $${toll.toFixed(2)}`;
    } else if (freeTime <= metroMin + 5) {
      overallWinner = "free";
      overallReason = `Free lanes are ${freeTime}m with $0 toll right now`;
    } else {
      overallWinner = "metro";
      overallReason = `$${metroTotalCost.toFixed(2)} total & avoids highway delays`;
    }
  }

  return (
    <div className="compare-panel">
      <div className="tolls-chips-rail">
        {COMMUTE_PRESETS.map((p) => {
          const active =
            fromInput.toLowerCase().includes(p.from.split(",")[0].toLowerCase()) &&
            toInput.toLowerCase().includes(p.to.split(",")[0].toLowerCase());
          return (
            <button
              key={p.id}
              type="button"
              className={"tolls-chip" + (active ? " active" : "")}
              onClick={() => {
                onFromChange(p.from);
                onToChange(p.to);
                onSubmitRoute(p.from, p.to);
              }}
            >
              {p.label}
            </button>
          );
        })}
      </div>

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
              placeholder="Origin (e.g. Vienna, VA)"
              aria-label="Commute origin"
            />
          </div>
          <div className="tolls-input-row">
            <span className="tolls-dot to" />
            <input
              className="tolls-input"
              value={toInput}
              onChange={(e) => onToChange(e.target.value)}
              placeholder="Destination (e.g. Metro Center)"
              aria-label="Commute destination"
            />
            <button
              type="submit"
              className="tolls-inline-go"
              disabled={commuteLoading}
              title="Compare Drive vs Metro"
            >
              {commuteLoading ? "···" : "→"}
            </button>
          </div>
          <button
            type="button"
            className="tolls-swap-btn"
            onClick={onSwapRoute}
            title="Swap origin and destination"
          >
            ⇅
          </button>
        </div>
      </form>

      {commuteError && <div className="tolls-error">{commuteError}</div>}

      {commute && overallWinner && (
        <>
          <div className={"winner-banner win-" + overallWinner}>
            <div className="winner-top">
              <span className="winner-kicker">RIGHT NOW WINNER</span>
              <button
                type="button"
                className="share-mini-btn"
                onClick={onShareCommute}
                title="Copy shareable commute link"
              >
                Share
              </button>
            </div>
            <div className="winner-title">
              {overallWinner === "metro"
                ? "Take Metro"
                : overallWinner === "express"
                ? "Drive Express Lanes"
                : "Drive Free Lanes"}
            </div>
            <div className="winner-reason">{overallReason}</div>
            <div className="winner-badges">
              <span className="w-pill">
                Fastest: <strong>{fastestWinner === "drive" ? `Drive (${driveFastestMin}m)` : `Metro (${metroMin}m)`}</strong>
              </span>
              <span className="w-pill">
                Cheapest: <strong>{cheapestWinner === "metro" ? `Metro ($${metroTotalCost?.toFixed(2)})` : "Free Lanes ($0 toll)"}</strong>
              </span>
            </div>
          </div>

          <div className="h2h-grid">
            <div className={"h2h-card" + (overallWinner !== "metro" ? " is-winner" : "")}>
              <div className="h2h-head">
                <span className="h2h-mode">DRIVE</span>
                {overallWinner !== "metro" && <span className="rec-tag">Best</span>}
              </div>
              <div className="h2h-big-time">{commute.express.etaMin} min</div>
              <div className="h2h-big-cost">
                {commute.express.totalToll === null
                  ? "Toll N/A"
                  : commute.express.totalToll === 0
                  ? "$0 toll"
                  : `$${commute.express.totalToll.toFixed(2)} toll`}
              </div>
              <div className="h2h-breakdown">
                <div className="h2h-row">
                  <span>Free lanes</span>
                  <strong>{commute.freeLanes.etaMin}m ($0)</strong>
                </div>
                <div className="h2h-row">
                  <span>Distance</span>
                  <strong>{commute.distanceMiles} mi</strong>
                </div>
                <div className="h2h-row">
                  <span>Traffic</span>
                  <strong>{commute.freeLanes.delayMin > 0 ? `+${commute.freeLanes.delayMin}m delay` : "Normal"}</strong>
                </div>
              </div>
              <div className="h2h-footnote">{commute.metro.driveParkingNote}</div>
            </div>

            <div className={"h2h-card" + (overallWinner === "metro" ? " is-winner" : "")}>
              <div className="h2h-head">
                <span className="h2h-mode">METRO</span>
                {overallWinner === "metro" && <span className="rec-tag">Best</span>}
              </div>
              <div className="h2h-big-time">{commute.metro.etaMin} min</div>
              <div className="h2h-big-cost">
                ${(metroTotalCost ?? commute.metro.fare).toFixed(2)}
                <span className="h2h-cost-sub"> total</span>
              </div>
              <div className="h2h-breakdown">
                <div className="h2h-row">
                  <span>{commute.metro.isPeak ? "Peak fare" : "Off-peak"}</span>
                  <strong>${commute.metro.fare.toFixed(2)}</strong>
                </div>
                <div className="h2h-row">
                  <span>Parking</span>
                  <strong>{commute.metro.parkingFee > 0 ? `$${commute.metro.parkingFee.toFixed(2)}` : "$0"}</strong>
                </div>
                <div className="h2h-row">
                  <span>Next train</span>
                  <strong>
                    {commute.metro.nextTrain ? (
                      <span className="h2h-train-inline">
                        <span
                          className="metro-line-dot"
                          style={{
                            background: LINE_COLORS[commute.metro.nextTrain.line],
                            color: LINE_META[commute.metro.nextTrain.line].text,
                          }}
                        >
                          {commute.metro.nextTrain.line[0]}
                        </span>
                        {commute.metro.nextTrain.minutes === 0
                          ? "Now"
                          : commute.metro.nextTrain.minutes !== null
                          ? `${commute.metro.nextTrain.minutes}m`
                          : "Live"}
                      </span>
                    ) : (
                      `~${commute.metro.waitMin ?? 6}m`
                    )}
                  </strong>
                </div>
              </div>
              <div className="h2h-footnote">
                {commute.metro.originStation.name} → {commute.metro.destStation.name}
              </div>
            </div>
          </div>
        </>
      )}

      <IncidentSummaryCard summary={traffic?.summary} onSelectIncident={onSelectIncident} />
    </div>
  );
}
