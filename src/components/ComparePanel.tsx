"use client";

import React, { useEffect, useState } from "react";
import type { CommutePayload } from "@/app/api/commute/route";
import type { TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import IncidentSummaryCard from "./IncidentSummaryCard";
import AddressPicker, { type SelectedAddress } from "./AddressPicker";
import { LINE_META, type LineCode } from "@/lib/types";

const LINE_COLORS: Record<LineCode, string> = {
  RD: "#f03e4d",
  OR: "#ff8c1a",
  SV: "#dce4ee",
  BL: "#1e9bff",
  YL: "#ffd426",
  GR: "#16c47f",
};

const STORAGE_HOME_KEY = "metro-live:saved-home-v1";
const STORAGE_WORK_KEY = "metro-live:saved-work-v1";

export interface RouteSubmitCoords {
  fromLat?: number;
  fromLon?: number;
  toLat?: number;
  toLon?: number;
}

interface ComparePanelProps {
  commute: CommutePayload | null;
  commuteLoading: boolean;
  commuteError: string | null;
  traffic: TrafficPayload | null;
  fromInput: string;
  toInput: string;
  onFromChange: (v: string) => void;
  onToChange: (v: string) => void;
  onSubmitRoute: (from?: string, to?: string, coords?: RouteSubmitCoords) => void;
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
  const [fromCoords, setFromCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [toCoords, setToCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [savedHome, setSavedHome] = useState<SelectedAddress | null>(null);
  const [savedWork, setSavedWork] = useState<SelectedAddress | null>(null);

  useEffect(() => {
    try {
      const h = window.localStorage.getItem(STORAGE_HOME_KEY);
      const w = window.localStorage.getItem(STORAGE_WORK_KEY);
      if (h) setSavedHome(JSON.parse(h) as SelectedAddress);
      if (w) setSavedWork(JSON.parse(w) as SelectedAddress);
    } catch {
      // ignore
    }
  }, []);

  function saveSlot(slot: "home" | "work") {
    const place =
      slot === "home"
        ? commute?.from || (fromCoords ? { label: fromInput, ...fromCoords } : null)
        : commute?.to || (toCoords ? { label: toInput, ...toCoords } : null);
    if (!place || !place.label) return;
    const obj: SelectedAddress = { label: place.label, lat: place.lat, lon: place.lon };
    try {
      window.localStorage.setItem(slot === "home" ? STORAGE_HOME_KEY : STORAGE_WORK_KEY, JSON.stringify(obj));
    } catch {
      // ignore
    }
    if (slot === "home") setSavedHome(obj);
    else setSavedWork(obj);
  }

  function applySaved(slot: "home" | "work") {
    const item = slot === "home" ? savedHome : savedWork;
    if (!item) return;
    if (slot === "home") {
      onFromChange(item.label);
      setFromCoords({ lat: item.lat, lon: item.lon });
      onSubmitRoute(item.label, toInput, {
        fromLat: item.lat,
        fromLon: item.lon,
        toLat: toCoords?.lat,
        toLon: toCoords?.lon,
      });
    } else {
      onToChange(item.label);
      setToCoords({ lat: item.lat, lon: item.lon });
      onSubmitRoute(fromInput, item.label, {
        fromLat: fromCoords?.lat,
        fromLon: fromCoords?.lon,
        toLat: item.lat,
        toLon: item.lon,
      });
    }
  }

  const ws = commute?.widgetSummary;
  const winnerKey = ws?.winner || "free-drive";

  return (
    <div className="compare-panel">
      {/* Saved Home / Work Quick Slots */}
      <div className="saved-slots-row">
        {savedHome ? (
          <button type="button" className="saved-slot-chip" onClick={() => applySaved("home")} title={savedHome.label}>
            🏠 Home: <strong>{savedHome.label.split(",")[0]}</strong>
          </button>
        ) : (
          <button type="button" className="saved-slot-chip ghost" onClick={() => saveSlot("home")}>
            + Save Home
          </button>
        )}
        {savedWork ? (
          <button type="button" className="saved-slot-chip" onClick={() => applySaved("work")} title={savedWork.label}>
            💼 Work: <strong>{savedWork.label.split(",")[0]}</strong>
          </button>
        ) : (
          <button type="button" className="saved-slot-chip ghost" onClick={() => saveSlot("work")}>
            + Save Dest
          </button>
        )}
        {(savedHome || savedWork) && commute && (
          <button
            type="button"
            className="saved-slot-mini"
            onClick={() => {
              saveSlot("home");
              saveSlot("work");
            }}
            title="Update saved Home & Work from current addresses"
          >
            Update
          </button>
        )}
      </div>

      {/* Exact Home -> Destination Address Autocomplete Form */}
      <form
        className="tolls-route-form"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmitRoute(fromInput, toInput, {
            fromLat: fromCoords?.lat,
            fromLon: fromCoords?.lon,
            toLat: toCoords?.lat,
            toLon: toCoords?.lon,
          });
        }}
      >
        <div className="tolls-inputs-wrap">
          <div className="tolls-inputs-col">
            <AddressPicker
              dotClass="from"
              value={fromInput}
              placeholder="Exact home address or area…"
              ariaLabel="Origin address"
              allowGps
              onChange={(v) => {
                onFromChange(v);
                setFromCoords(null);
              }}
              onSelect={(addr) => {
                setFromCoords({ lat: addr.lat, lon: addr.lon });
                onSubmitRoute(addr.label, toInput, {
                  fromLat: addr.lat,
                  fromLon: addr.lon,
                  toLat: toCoords?.lat,
                  toLon: toCoords?.lon,
                });
              }}
            />
            <AddressPicker
              dotClass="to"
              value={toInput}
              placeholder="Exact destination address or Metro…"
              ariaLabel="Destination address"
              onChange={(v) => {
                onToChange(v);
                setToCoords(null);
              }}
              onSelect={(addr) => {
                setToCoords({ lat: addr.lat, lon: addr.lon });
                onSubmitRoute(fromInput, addr.label, {
                  fromLat: fromCoords?.lat,
                  fromLon: fromCoords?.lon,
                  toLat: addr.lat,
                  toLon: addr.lon,
                });
              }}
              rightSlot={
                <button
                  type="submit"
                  className="tolls-go-btn"
                  disabled={commuteLoading}
                  title="Compare Free Drive, Express Lanes & Metro"
                >
                  {commuteLoading ? "···" : "→"}
                </button>
              }
            />
          </div>
          <button
            type="button"
            className="tolls-swap-btn"
            onClick={() => {
              const prevFrom = fromCoords;
              setFromCoords(toCoords);
              setToCoords(prevFrom);
              onSwapRoute();
            }}
            title="Swap origin and destination"
          >
            ⇅
          </button>
        </div>
      </form>

      {commuteError && <div className="tolls-error">{commuteError}</div>}

      {commute && ws && (
        <>
          {/* Best Option Right Now Banner */}
          <div className={"winner-banner win-" + (winnerKey === "free-drive" ? "free" : winnerKey)}>
            <div className="winner-top">
              <span className="winner-kicker">BEST OPTION RIGHT NOW</span>
              <button
                type="button"
                className="share-mini-btn"
                onClick={onShareCommute}
                title="Copy shareable commute link"
              >
                Share
              </button>
            </div>
            <div className="winner-title">{ws.winnerLabel}</div>
            <div className="winner-reason">{ws.winnerReason}</div>
            <div className="winner-badges">
              <span className="w-pill">
                Door-to-door · <strong>{commute.distanceMiles} mi</strong>
              </span>
              <span className="w-pill">
                Updated <strong>{ws.updatedAtET}</strong>
              </span>
            </div>
          </div>

          {/* 3-Way Door-to-Door Comparison Cards */}
          <div className="threeway-stack">
            {/* 1. Free Drive */}
            <div className={"tw-card" + (winnerKey === "free-drive" ? " is-winner" : "")}>
              <div className="tw-head">
                <div className="tw-title-row">
                  <span className="tw-badge free">FREE DRIVE</span>
                  <span className="tw-sub">{commute.distanceMiles} mi · non-toll</span>
                </div>
                <div className="tw-metrics">
                  <strong className="tw-time">{commute.freeLanes.etaMin}m</strong>
                  <span className="tw-cost ok">$0 toll</span>
                </div>
              </div>
              <div className="tw-foot">
                <span>{commute.freeLanes.delayNote}</span>
                <span>{commute.metro.driveParkingNote}</span>
              </div>
            </div>

            {/* 2. Express Lanes */}
            <div className={"tw-card" + (winnerKey === "express" ? " is-winner" : "")}>
              <div className="tw-head">
                <div className="tw-title-row">
                  <span className="tw-badge express">EXPRESS LANES</span>
                  <span className="tw-sub">
                    {commute.express.timeSavedMin > 0
                      ? `Saves ${commute.express.timeSavedMin}m · ${commute.express.verdict}`
                      : commute.express.verdict}
                  </span>
                </div>
                <div className="tw-metrics">
                  <strong className="tw-time">{commute.express.etaMin}m</strong>
                  <span className="tw-cost">
                    {commute.express.totalToll === null
                      ? "N/A"
                      : commute.express.totalToll === 0
                      ? "Free"
                      : `$${commute.express.totalToll.toFixed(2)}`}
                  </span>
                </div>
              </div>
              {commute.express.segments.length > 0 && (
                <div className="tw-segs">
                  {commute.express.segments.map((s, idx) => (
                    <div key={idx} className="tw-seg-row">
                      <span>
                        {s.corridorName} {s.direction} ({s.entryLabel} → {s.exitLabel})
                      </span>
                      <strong>
                        {s.status === "free-off-peak" || s.price === 0
                          ? "Free"
                          : s.price !== null
                          ? `$${s.price.toFixed(2)}`
                          : s.status === "closed"
                          ? "Closed"
                          : "N/A"}
                      </strong>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 3. Door-to-Door Metro */}
            <div className={"tw-card" + (winnerKey === "metro" ? " is-winner" : "")}>
              <div className="tw-head">
                <div className="tw-title-row">
                  <span className="tw-badge metro">DOOR-TO-DOOR METRO</span>
                  <span className="tw-sub">
                    {commute.metro.originStation.name} → {commute.metro.destStation.name}
                  </span>
                </div>
                <div className="tw-metrics">
                  <strong className="tw-time">{commute.metro.etaMin}m</strong>
                  <span className="tw-cost">{"$" + commute.metro.totalCost.toFixed(2)}</span>
                </div>
              </div>

              <div className="tw-legs">
                <div className="tw-leg-row">
                  <span>
                    {commute.metro.accessMode === "walk" ? "🚶 Walk" : "🚗 Drive & park"} to{" "}
                    <strong>{commute.metro.originStation.name}</strong>
                  </span>
                  <strong>
                    {commute.metro.accessMin}m · {commute.metro.originAccessMiles} mi
                  </strong>
                </div>
                <div className="tw-leg-row">
                  <span>
                    🚇 Metro ride ({commute.metro.railMin}m) + wait ({commute.metro.waitMin}m)
                  </span>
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
                      `~${commute.metro.waitMin}m`
                    )}
                  </strong>
                </div>
                <div className="tw-leg-row">
                  <span>
                    🚶 Walk from <strong>{commute.metro.destStation.name}</strong>
                  </span>
                  <strong>
                    {commute.metro.egressMin}m · {commute.metro.destWalkMiles} mi
                  </strong>
                </div>
              </div>

              <div className="tw-foot">
                <span>
                  {commute.metro.isPeak ? "Peak" : "Off-peak"} fare {"$" + commute.metro.fare.toFixed(2)}
                </span>
                <span>
                  Parking {commute.metro.parkingFee > 0 ? `$${commute.metro.parkingFee.toFixed(2)}` : "$0"}
                </span>
              </div>
            </div>
          </div>
        </>
      )}

      <IncidentSummaryCard summary={traffic?.summary} onSelectIncident={onSelectIncident} />
    </div>
  );
}
