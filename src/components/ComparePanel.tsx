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

  // Progressive disclosure: all option rows start collapsed
  const [openOption, setOpenOption] = useState<null | "free-drive" | "express" | "metro">(null);
  useEffect(() => {
    setOpenOption(null);
  }, [commute?.from?.label, commute?.to?.label]);

  const money = (n: number | null | undefined) =>
    n === null || n === undefined ? "N/A" : `$${n.toFixed(2)}`;
  const shortStation = (name: string) =>
    name.replace(/\bWest\b/g, "W").replace(/\bEast\b/g, "E").replace(/\bStation\b/g, "").trim();

  const expressToll = commute?.express.totalToll ?? null;
  const expressCostLabel =
    expressToll === null ? "N/A" : expressToll === 0 ? "$0" : money(expressToll);
  const liveWait =
    commute?.metro.nextTrain && commute.metro.nextTrain.minutes !== null
      ? commute.metro.nextTrain.minutes
      : commute?.metro.waitMin ?? 0;
  const liveWaitKnown = Boolean(commute?.metro.nextTrain && commute.metro.nextTrain.minutes !== null);

  const heroName =
    winnerKey === "express" ? "Express Lanes" : winnerKey === "metro" ? "Metro" : "Free Drive";
  const heroMin =
    winnerKey === "express"
      ? commute?.express.etaMin
      : winnerKey === "metro"
      ? commute?.metro.etaMin
      : commute?.freeLanes.etaMin;
  const heroCost =
    winnerKey === "express"
      ? expressCostLabel
      : winnerKey === "metro"
      ? money(commute?.metro.totalCost)
      : "$0";

  let heroSub = "";
  if (commute) {
    const savedVsFree = Math.max(0, commute.freeLanes.etaMin - (heroMin ?? 0));
    if (winnerKey === "express") {
      const tollPart =
        expressToll === null
          ? "toll unavailable"
          : expressToll === 0
          ? "$0 toll right now"
          : `${money(expressToll)} live toll`;
      heroSub =
        commute.express.timeSavedMin > 0
          ? `Saves ${commute.express.timeSavedMin} min vs. Free Drive · ${tollPart}`
          : `Same time as Free Drive · ${tollPart}`;
    } else if (winnerKey === "metro") {
      const route = `${shortStation(commute.metro.originStation.name)} → ${shortStation(commute.metro.destStation.name)}`;
      heroSub =
        savedVsFree > 0
          ? `Saves ${savedVsFree} min vs. Free Drive · ${route}`
          : `${money(commute.metro.totalCost)} door-to-door · ${route}`;
    } else {
      heroSub =
        expressToll && expressToll > 0
          ? `${money(0)} toll · skip the ${money(expressToll)} Express toll` +
            (commute.express.timeSavedMin > 0 ? ` (only saves ${commute.express.timeSavedMin} min)` : "")
          : `${commute.freeLanes.etaMin} min door-to-door · $0 toll`;
    }
  }

  const showMetroRow = metroPractical || showImpracticalMetro;
  const optionOrder: Array<"express" | "free-drive" | "metro"> = showMetroRow
    ? ["express", "free-drive", "metro"]
    : ["express", "free-drive"];

  const optionRows: Record<
    "express" | "free-drive" | "metro",
    { name: string; note: string; min: number; cost: string; detail: React.ReactNode }
  > = {
    express: {
      name: "Express Lanes",
      note: commute
        ? commute.express.timeSavedMin > 0
          ? `Saves ${commute.express.timeSavedMin}m`
          : commute.express.verdict
        : "",
      min: commute?.express.etaMin ?? 0,
      cost: expressCostLabel,
      detail: commute ? (
        <>
          {commute.express.segments.length > 0 ? (
            commute.express.segments.map((sg, idx) => (
              <div key={idx} className="cv-detail-row">
                <span>
                  {sg.corridorName} {sg.direction}{" "}
                  <span className="cv-detail-muted">
                    ({sg.entryLabel} → {sg.exitLabel})
                  </span>
                </span>
                <strong>
                  {sg.status === "free-off-peak" || sg.price === 0
                    ? "Free"
                    : sg.price !== null
                    ? money(sg.price)
                    : sg.status === "closed"
                    ? "Closed"
                    : "N/A"}
                </strong>
              </div>
            ))
          ) : (
            <div className="cv-detail-row">
              <span>No Express Lane segments on this route</span>
            </div>
          )}
          <div className="cv-detail-row cv-detail-foot">
            <span>
              {commute.express.timeSavedMin > 0
                ? `Saves ${commute.express.timeSavedMin} min vs. Free Drive`
                : "No time saved vs. Free Drive"}
              {commute.express.dollarsPerMinSaved !== null && commute.express.timeSavedMin > 0
                ? ` · ${money(commute.express.dollarsPerMinSaved)} per min saved`
                : ""}
            </span>
            <strong>{commute.express.verdict}</strong>
          </div>
        </>
      ) : null,
    },
    "free-drive": {
      name: "Free Drive",
      note: commute
        ? commute.freeLanes.delayMin > 0
          ? `+${commute.freeLanes.delayMin}m traffic`
          : "Normal flow"
        : "",
      min: commute?.freeLanes.etaMin ?? 0,
      cost: "$0",
      detail: commute ? (
        <>
          <div className="cv-detail-row">
            <span>Distance · non-toll roads</span>
            <strong>{commute.distanceMiles} mi</strong>
          </div>
          <div className="cv-detail-row">
            <span>Traffic</span>
            <strong>{commute.freeLanes.delayNote}</strong>
          </div>
          <div className="cv-detail-row">
            <span>Parking</span>
            <strong>{commute.metro.driveParkingNote}</strong>
          </div>
        </>
      ) : null,
    },
    metro: {
      name: "Metro",
      note: commute
        ? `${shortStation(commute.metro.originStation.name)} → ${shortStation(commute.metro.destStation.name)}`
        : "",
      min: commute?.metro.etaMin ?? 0,
      cost: money(commute?.metro.totalCost),
      detail: commute ? (
        <>
          <div className="cv-detail-row">
            <span>
              {commute.metro.accessMode === "walk" ? "Walk" : "Drive & park"} to{" "}
              {commute.metro.originStation.name}
            </span>
            <strong>
              {commute.metro.accessMin} min · {commute.metro.originAccessMiles} mi
            </strong>
          </div>
          <div className="cv-detail-row">
            <span className="cv-detail-train">
              {liveWaitKnown ? "Next train in" : "Est. wait"}{" "}
              {commute.metro.nextTrain && (
                <span
                  className="metro-line-dot"
                  style={{
                    background: LINE_COLORS[commute.metro.nextTrain.line],
                    color: LINE_META[commute.metro.nextTrain.line].text,
                  }}
                >
                  {commute.metro.nextTrain.line[0]}
                </span>
              )}
              <strong className="cv-detail-wait">
                {liveWaitKnown && liveWait === 0 ? "now" : `${liveWait} min`}
              </strong>
            </span>
            <strong>Metro ride {commute.metro.railMin} min</strong>
          </div>
          <div className="cv-detail-row">
            <span>Walk from {commute.metro.destStation.name}</span>
            <strong>
              {commute.metro.egressMin} min · {commute.metro.destWalkMiles} mi
            </strong>
          </div>
          <div className="cv-detail-row cv-detail-foot">
            <span>
              {commute.metro.isPeak ? "Peak" : "Off-peak"} fare {money(commute.metro.fare)}
              {commute.metro.parkingFee > 0 ? ` + ${money(commute.metro.parkingFee)} parking` : ""}
            </span>
            <strong>Total {money(commute.metro.totalCost)}</strong>
          </div>
        </>
      ) : null,
    },
  };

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
          {/* Hero Verdict — one answer at a glance */}
          <section
            className={"cv-hero win-" + (winnerKey === "free-drive" ? "free" : winnerKey)}
            aria-label="Best option right now"
          >
            <div className="cv-hero-top">
              <div className="cv-hero-eyebrow">
                <span className="cv-hero-kicker">
                  {metroPractical ? "BEST RIGHT NOW" : "BEST DRIVE RIGHT NOW"}
                </span>
                {tollBadge && (
                  <span className={"qg-toll-badge tone-" + tollBadge.tone}>{tollBadge.label}</span>
                )}
              </div>
              <div className="cv-hero-actions">
                {goUrl && (
                  <a
                    href={goUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cv-go-btn"
                    title="Launch turn-by-turn directions"
                  >
                    Go ↗
                  </a>
                )}
                <button
                  type="button"
                  className="cv-share-btn"
                  onClick={onShareCommute}
                  title="Copy shareable commute link"
                >
                  Share
                </button>
              </div>
            </div>

            <div className="cv-hero-main">
              <span className="cv-hero-name">{heroName}</span>
              <span className="cv-hero-nums">
                <strong>{heroMin}</strong>
                <span className="cv-hero-unit">min</span>
                <span className="cv-hero-sep">·</span>
                <strong>{heroCost}</strong>
              </span>
            </div>
            <div className="cv-hero-sub">{heroSub}</div>
          </section>

          {/* Three single-line option rows — collapsed by default, tap to expand */}
          <div className="cv-options" role="list">
            {optionOrder.map((key) => {
              const isOpen = openOption === key;
              const isWinner = winnerKey === key;
              const row = optionRows[key];
              return (
                <div
                  key={key}
                  role="listitem"
                  className={
                    "cv-opt" +
                    (isWinner ? " is-winner" : "") +
                    (isOpen ? " is-open" : "") +
                    " opt-" +
                    (key === "free-drive" ? "free" : key)
                  }
                >
                  <button
                    type="button"
                    className="cv-opt-row"
                    aria-expanded={isOpen}
                    onClick={() => setOpenOption(isOpen ? null : key)}
                  >
                    <span className={"cv-opt-dot dot-" + (key === "free-drive" ? "free" : key)} />
                    <span className="cv-opt-name">
                      {row.name}
                      {isWinner && <span className="cv-best">Best</span>}
                    </span>
                    <span className="cv-opt-note">{row.note}</span>
                    <span className="cv-opt-time">{row.min}m</span>
                    <span className="cv-opt-cost">{row.cost}</span>
                    <span className="cv-chev" aria-hidden="true">
                      ▾
                    </span>
                  </button>
                  <div className="cv-opt-detail" aria-hidden={!isOpen}>
                    <div className="cv-opt-detail-inner">{row.detail}</div>
                  </div>
                </div>
              );
            })}

            {!metroPractical && !showImpracticalMetro && (
              <button
                type="button"
                className="cv-metro-tucked"
                onClick={() => setShowImpracticalMetro(true)}
              >
                <span>
                  Metro not practical · {commute.metro.destWalkMiles} mi from{" "}
                  {commute.metro.destStation.name}
                </span>
                <span className="cv-metro-tucked-act">Show anyway ▾</span>
              </button>
            )}
          </div>
        </>
      )}

      <IncidentSummaryCard
        summary={traffic?.summary}
        onSelectIncident={onSelectIncident}
        compactCollapsible
      />

      {commute && ws && (
        <div className="cv-footer">
          {commute.distanceMiles} mi door-to-door · Updated{" "}
          {/ET\s*$/.test(ws.updatedAtET) ? ws.updatedAtET : `${ws.updatedAtET} ET`}
        </div>
      )}
    </div>
  );
}
