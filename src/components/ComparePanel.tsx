"use client";

import React, { useEffect, useState } from "react";
import type { CommutePayload } from "@/app/api/commute/route";
import type { TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import IncidentSummaryCard from "./IncidentSummaryCard";
import AddressPicker, { type SelectedAddress } from "./AddressPicker";
import { LINE_META, type LineCode } from "@/lib/types";
import {
  getMapsGoUrl,
  getTollStatusBadge,
  PLACE_ICON_OPTIONS,
  type PlaceIcon,
  type SavedPlace,
  type SavedPlacesStore,
} from "@/lib/saved-places";

const LINE_COLORS: Record<LineCode, string> = {
  RD: "#f03e4d",
  OR: "#ff8c1a",
  SV: "#dce4ee",
  BL: "#1e9bff",
  YL: "#ffd426",
  GR: "#16c47f",
};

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
  savedPlaces: SavedPlacesStore;
  onUpdateSavedPlaces: (next: SavedPlacesStore) => void;
  onSelectSavedDest: (destId: string) => void;
  onFromChange: (v: string) => void;
  onToChange: (v: string) => void;
  onPickOriginPin?: (addr: SelectedAddress) => void;
  onPickDestPin?: (addr: SelectedAddress) => void;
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
  savedPlaces,
  onUpdateSavedPlaces,
  onSelectSavedDest,
  onFromChange,
  onToChange,
  onPickOriginPin,
  onPickDestPin,
  onSubmitRoute,
  onSwapRoute,
  onShareCommute,
  onSelectIncident,
}: ComparePanelProps) {
  const [fromCoords, setFromCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [toCoords, setToCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [showImpracticalMetro, setShowImpracticalMetro] = useState(false);

  // Add / Edit Saved Place inline form state
  const [editorMode, setEditorMode] = useState<null | "home" | "add-dest" | { editId: string }>(null);
  const [draftName, setDraftName] = useState("");
  const [draftIcon, setDraftIcon] = useState<PlaceIcon>("💼");
  const [draftAddrText, setDraftAddrText] = useState("");
  const [draftAddrCoords, setDraftAddrCoords] = useState<{ lat: number; lon: number } | null>(null);

  // Reset impractical-Metro toggle whenever route destination changes
  useEffect(() => {
    setShowImpracticalMetro(false);
  }, [commute?.from?.label, commute?.to?.label]);

  function openHomeEditor() {
    setEditorMode("home");
    setDraftAddrText(savedPlaces.home?.label || fromInput || "");
    setDraftAddrCoords(
      savedPlaces.home
        ? { lat: savedPlaces.home.lat, lon: savedPlaces.home.lon }
        : fromCoords || (commute?.from ? { lat: commute.from.lat, lon: commute.from.lon } : null)
    );
  }

  function openAddDestEditor() {
    setEditorMode("add-dest");
    const hasWork = savedPlaces.destinations.some((d) => d.name.toLowerCase() === "work");
    const hasGym = savedPlaces.destinations.some((d) => d.name.toLowerCase() === "gym");
    setDraftName(!hasWork ? "Work" : !hasGym ? "Gym" : "");
    setDraftIcon(!hasWork ? "💼" : !hasGym ? "🏋️" : "📍");
    setDraftAddrText("");
    setDraftAddrCoords(null);
  }

  function openEditDestEditor(dest: SavedPlace) {
    setEditorMode({ editId: dest.id });
    setDraftName(dest.name);
    setDraftIcon(dest.icon);
    setDraftAddrText(dest.label);
    setDraftAddrCoords({ lat: dest.lat, lon: dest.lon });
  }

  async function resolveDraftCoords(): Promise<{ label: string; lat: number; lon: number } | null> {
    const label = draftAddrText.trim();
    if (!label) return null;
    if (draftAddrCoords) {
      return { label, lat: draftAddrCoords.lat, lon: draftAddrCoords.lon };
    }
    try {
      const r = await fetch(`/api/geocode?q=${encodeURIComponent(label)}`, { cache: "no-store" });
      if (r.ok) {
        const j = (await r.json()) as { results?: Array<{ label: string; lat: number; lon: number }> };
        if (j.results?.[0]) {
          return { label: j.results[0].label, lat: j.results[0].lat, lon: j.results[0].lon };
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  async function handleSavePlaceForm(e: React.FormEvent) {
    e.preventDefault();
    const resolved = await resolveDraftCoords();
    if (!resolved) return;

    if (editorMode === "home") {
      const next: SavedPlacesStore = {
        ...savedPlaces,
        home: resolved,
      };
      onUpdateSavedPlaces(next);
      onFromChange(resolved.label);
      setFromCoords({ lat: resolved.lat, lon: resolved.lon });
      onPickOriginPin?.(resolved);
      setEditorMode(null);
      const activeDest =
        next.destinations.find((d) => d.id === next.activeDestId) || next.destinations[0];
      if (activeDest) {
        onSubmitRoute(resolved.label, activeDest.label, {
          fromLat: resolved.lat,
          fromLon: resolved.lon,
          toLat: activeDest.lat,
          toLon: activeDest.lon,
        });
      }
      return;
    }

    const cleanName = draftName.trim() || resolved.label.split(",")[0].slice(0, 16);
    if (editorMode === "add-dest") {
      const id = `place-${Date.now().toString(36)}`;
      const newPlace: SavedPlace = {
        id,
        name: cleanName,
        icon: draftIcon,
        label: resolved.label,
        lat: resolved.lat,
        lon: resolved.lon,
      };
      const next: SavedPlacesStore = {
        ...savedPlaces,
        destinations: [...savedPlaces.destinations, newPlace],
        activeDestId: id,
      };
      onUpdateSavedPlaces(next);
      onPickDestPin?.(resolved);
      setEditorMode(null);
      if (next.home) {
        onFromChange(next.home.label);
        onToChange(newPlace.label);
        onSubmitRoute(next.home.label, newPlace.label, {
          fromLat: next.home.lat,
          fromLon: next.home.lon,
          toLat: newPlace.lat,
          toLon: newPlace.lon,
        });
      }
      return;
    }

    if (editorMode && typeof editorMode === "object") {
      const updated = savedPlaces.destinations.map((d) =>
        d.id === editorMode.editId
          ? { ...d, name: cleanName, icon: draftIcon, label: resolved.label, lat: resolved.lat, lon: resolved.lon }
          : d
      );
      onUpdateSavedPlaces({ ...savedPlaces, destinations: updated });
      onPickDestPin?.(resolved);
      setEditorMode(null);
    }
  }

  function deleteDest(id: string) {
    const remaining = savedPlaces.destinations.filter((d) => d.id !== id);
    const nextActive =
      savedPlaces.activeDestId === id ? remaining[0]?.id ?? null : savedPlaces.activeDestId;
    onUpdateSavedPlaces({
      ...savedPlaces,
      destinations: remaining,
      activeDestId: nextActive,
    });
  }

  const ws = commute?.widgetSummary;
  const winnerKey = ws?.winner || "free-drive";
  const metroPractical = commute?.metro?.metroPractical ?? ws?.metroPractical ?? true;
  const tollBadge = getTollStatusBadge(commute?.express?.totalToll ?? null);
  const goUrl = commute?.to
    ? getMapsGoUrl(commute.to, winnerKey === "metro" ? "transit" : "drive")
    : null;

  return (
    <div className="compare-panel">
      {/* Multi-Destination Saved Places Manager */}
      <div className="sp-section">
        <div className="sp-header">
          <span className="sp-title">SAVED PLACES</span>
          <div className="sp-header-actions">
            <button
              type="button"
              className="sp-mini-btn"
              onClick={openHomeEditor}
              title={savedPlaces.home ? `Edit Home: ${savedPlaces.home.label}` : "Set your exact Home address"}
            >
              🏠 {savedPlaces.home ? "Edit Home" : "+ Home"}
            </button>
            <button
              type="button"
              className="sp-mini-btn primary"
              onClick={openAddDestEditor}
              title="Add a saved destination (Work, Gym, DCA, etc.)"
            >
              + Add Place
            </button>
          </div>
        </div>

        {savedPlaces.home && (
          <div className="sp-home-line" title={savedPlaces.home.label}>
            <span className="sp-home-tag">🏠 Home</span>
            <span className="sp-home-addr">{savedPlaces.home.label}</span>
          </div>
        )}

        {savedPlaces.destinations.length > 0 && (
          <div className="sp-chips">
            {savedPlaces.destinations.map((dest) => {
              const isActive = dest.id === savedPlaces.activeDestId;
              return (
                <div key={dest.id} className={"sp-chip-group" + (isActive ? " active" : "")}>
                  <button
                    type="button"
                    className="sp-chip-main"
                    onClick={() => onSelectSavedDest(dest.id)}
                    title={`Compare commute to ${dest.label}`}
                  >
                    <span>{dest.icon}</span>
                    <strong>{dest.name}</strong>
                  </button>
                  <button
                    type="button"
                    className="sp-chip-act"
                    onClick={() => openEditDestEditor(dest)}
                    title={`Edit ${dest.name}`}
                    aria-label={`Edit ${dest.name}`}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="sp-chip-act del"
                    onClick={() => deleteDest(dest.id)}
                    title={`Delete ${dest.name}`}
                    aria-label={`Delete ${dest.name}`}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {editorMode && (
          <form className="sp-editor" onSubmit={handleSavePlaceForm}>
            <div className="sp-editor-title">
              {editorMode === "home"
                ? "Set Home Address"
                : editorMode === "add-dest"
                ? "Add Saved Destination"
                : "Edit Destination"}
            </div>
            {editorMode !== "home" && (
              <div className="sp-editor-row">
                <div className="sp-icon-row">
                  {PLACE_ICON_OPTIONS.map((opt) => (
                    <button
                      key={opt.icon}
                      type="button"
                      className={"sp-icon-pick" + (draftIcon === opt.icon ? " active" : "")}
                      onClick={() => setDraftIcon(opt.icon)}
                      title={opt.label}
                    >
                      {opt.icon}
                    </button>
                  ))}
                </div>
                <input
                  className="sp-name-input"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder="Label (Work, Gym, DCA…)"
                  aria-label="Place name"
                  maxLength={24}
                />
              </div>
            )}
            <AddressPicker
              dotClass={editorMode === "home" ? "from" : "to"}
              value={draftAddrText}
              placeholder={editorMode === "home" ? "Exact home street address…" : "Exact street address or place…"}
              ariaLabel={editorMode === "home" ? "Saved home address" : "Saved destination address"}
              allowGps={editorMode === "home"}
              onChange={(v) => {
                setDraftAddrText(v);
                setDraftAddrCoords(null);
              }}
              onSelect={(addr) => {
                setDraftAddrText(addr.label);
                setDraftAddrCoords({ lat: addr.lat, lon: addr.lon });
              }}
            />
            <div className="sp-editor-actions">
              <button type="button" className="sp-cancel-btn" onClick={() => setEditorMode(null)}>
                Cancel
              </button>
              <button type="submit" className="sp-save-btn">
                Save Place
              </button>
            </div>
          </form>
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
              placeholder="Exact home address or place…"
              ariaLabel="Origin address"
              allowGps
              onChange={(v) => {
                onFromChange(v);
                setFromCoords(null);
              }}
              onSelect={(addr) => {
                setFromCoords({ lat: addr.lat, lon: addr.lon });
                onPickOriginPin?.(addr);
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
              placeholder="Exact destination, gym, or Metro…"
              ariaLabel="Destination address"
              onChange={(v) => {
                onToChange(v);
                setToCoords(null);
              }}
              onSelect={(addr) => {
                setToCoords({ lat: addr.lat, lon: addr.lon });
                onPickDestPin?.(addr);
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
              <span className="winner-kicker">
                {metroPractical ? "BEST OPTION RIGHT NOW" : "BEST DRIVE OPTION"}
              </span>
              <div className="winner-top-actions">
                {goUrl && (
                  <a
                    href={goUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="winner-go-btn"
                    title="Launch turn-by-turn directions"
                  >
                    Go ↗
                  </a>
                )}
                <button
                  type="button"
                  className="share-mini-btn"
                  onClick={onShareCommute}
                  title="Copy shareable commute link"
                >
                  Share
                </button>
              </div>
            </div>
            <div className="winner-title">
              {ws.winnerLabel}
              {tollBadge && (
                <span className={"qg-toll-badge inline tone-" + tollBadge.tone}>
                  {tollBadge.label}
                </span>
              )}
            </div>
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

          {/* 3-Way (or Smart 2-Way Driving-Only) Door-to-Door Comparison Cards */}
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

            {/* 3. Door-to-Door Metro (smartly collapsed when Metro isn't practical for suburban/driving trips) */}
            {!metroPractical && !showImpracticalMetro ? (
              <button
                type="button"
                className="metro-impractical-toggle"
                onClick={() => setShowImpracticalMetro(true)}
              >
                <span>
                  🚇 Metro not practical ({commute.metro.destWalkMiles} mi from{" "}
                  {commute.metro.destStation.name})
                </span>
                <strong>Show anyway ▾</strong>
              </button>
            ) : (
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
            )}
          </div>
        </>
      )}

      <IncidentSummaryCard summary={traffic?.summary} onSelectIncident={onSelectIncident} />
    </div>
  );
}
