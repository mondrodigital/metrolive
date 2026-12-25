"use client";

import React, { useEffect, useRef, useState } from "react";
import type { CommutePayload } from "@/app/api/commute/route";
import { CITY } from "@/lib/city";
import { getMapsGoUrl, type SavedPlacesStore } from "@/lib/saved-places";
import type { CorridorId, PresetPlace } from "@/lib/toll-corridors";
import type { TollsPayload } from "@/lib/tolls-service";
import type { TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import { buildVerdict, type LaneKey } from "@/lib/verdict";
import IncidentSummaryCard from "./IncidentSummaryCard";
import LaneDetail from "./LaneDetail";
import TollHistoryChart from "./TollHistoryChart";
import TollStrip from "./TollStrip";

/** mini: one line. glance: what matters now. full: room for opened details. */
export type SheetSize = "mini" | "glance" | "full";
export type PanelView = "glance" | "trip" | "search";
export type Section = "metro" | "roads" | "history";

const SIZES: SheetSize[] = ["mini", "glance", "full"];

interface GlancePanelProps {
  size: SheetSize;
  onSize: (s: SheetSize) => void;
  view: PanelView;
  onView: (v: PanelView) => void;
  /** Rendered in place of the glance when view is "trip" or "search". */
  subview: React.ReactNode;

  savedPlaces: SavedPlacesStore;
  quickPlaces: PresetPlace[];
  activePlaceId: string | null;
  tripLabel: { from: string; to: string };
  onPickSaved: (id: string) => void;
  onPickQuick: (p: PresetPlace) => void;
  onAddPlace: () => void;
  onSwap: () => void;
  onShare: () => void;

  commute: CommutePayload | null;
  commuteLoading: boolean;
  commuteError: string | null;
  onRetry: () => void;
  onOpenLane: (lane: LaneKey) => void;

  tolls: TollsPayload | null;
  tollsDown: boolean;
  dirGroup: "eb-nb" | "wb-sb";
  onDirGroupChange: (d: "eb-nb" | "wb-sb") => void;
  onFocusCorridor: (id: CorridorId) => void;

  traffic: TrafficPayload | null;
  trafficDown: boolean;
  onSelectIncident: (inc: TrafficIncident) => void;
  showCameras: boolean;
  onToggleCameras: () => void;

  section: Section | null;
  onSection: (s: Section | null) => void;
  metroSummary: { text: string; badge: string | null };
  metroDetail: React.ReactNode;
}

function roadsSummary(t: TrafficPayload | null, down: boolean): { text: string; badge: string | null } {
  if (!t && !down) return { text: "Checking roads…", badge: null };
  // The state always reports cameras, so none at all means the feed is down, not that roads are clear.
  if (!t || (t.counts.cameras === 0 && t.counts.incidents === 0)) {
    return { text: "Road reports aren't available right now", badge: null };
  }
  const n = t.summary.highImpactCount;
  if (n > 0) {
    const first = t.summary.topIncidents[0];
    return {
      text: first ? `${first.type} on ${first.route}` : "Major delays",
      badge: `${n} major`,
    };
  }
  return { text: "No major delays", badge: null };
}

export default function GlancePanel(p: GlancePanelProps) {
  const [lane, setLane] = useState<LaneKey | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; h: number; moved: boolean } | null>(null);

  const tripKey = `${p.tripLabel.from}>${p.tripLabel.to}`;
  useEffect(() => setLane(null), [tripKey]);
  useEffect(() => {
    if (p.size !== "full") bodyRef.current?.scrollTo({ top: 0 });
  }, [p.size]);
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [p.view]);
  // Bring a just-opened section to the top once the sheet has finished growing
  useEffect(() => {
    if (!p.section) return;
    const id = window.setTimeout(() => {
      const body = bodyRef.current;
      const el = body?.querySelector<HTMLElement>(".bl-disc.is-open");
      if (!body || !el) return;
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const top = body.scrollTop + el.getBoundingClientRect().top - body.getBoundingClientRect().top;
      body.scrollTo({ top, behavior: calm ? "auto" : "smooth" });
    }, 300);
    return () => window.clearTimeout(id);
  }, [p.section]);

  const verdict = p.commute ? buildVerdict(p.commute) : null;
  const winner = verdict?.lanes.find((l) => l.key === verdict.winner) ?? null;
  const roads = roadsSummary(p.traffic, p.trafficDown);
  const hasPlaces = p.savedPlaces.destinations.length > 0;

  function endDrag(e: React.PointerEvent) {
    const d = drag.current;
    drag.current = null;
    if (!d || !panelRef.current) return;
    panelRef.current.style.height = "";
    panelRef.current.classList.remove("is-dragging");
    if (!d.moved) return;
    const dy = e.clientY - d.y;
    const step = Math.abs(dy) < 30 ? 0 : dy < 0 ? 1 : -1;
    const next = SIZES[Math.max(0, Math.min(2, SIZES.indexOf(p.size) + step))];
    p.onSize(next);
  }

  const toggleSection = (s: Section) => {
    const opening = p.section !== s;
    p.onSection(opening ? s : null);
    if (opening) p.onSize("full");
  };

  const disclosure = (
    id: Section,
    label: string,
    summary: { text: string; badge: string | null },
    body: React.ReactNode
  ) => {
    const open = p.section === id;
    return (
      <section className={"bl-disc" + (open ? " is-open" : "")}>
        <button
          type="button"
          className="bl-disc-head"
          aria-expanded={open}
          onClick={() => toggleSection(id)}
        >
          <span className="bl-disc-label">{label}</span>
          <span className="bl-disc-text">{summary.text}</span>
          {summary.badge && <span className="bl-badge">{summary.badge}</span>}
          <Chevron />
        </button>
        {open && <div className="bl-disc-body">{body}</div>}
      </section>
    );
  };

  return (
    <>
      <header className="bl-header">
        <span className="bl-brand">
          Bestlane <span className="bl-city">{CITY.tag}</span>
        </span>
        <button
          type="button"
          className="bl-icon"
          aria-label="Search stations and trains"
          onClick={() => {
            p.onView("search");
            p.onSize("full");
          }}
        >
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="9" cy="9" r="6" />
            <path d="M13.5 13.5 18 18" />
          </svg>
        </button>
        <button
          type="button"
          className={"bl-icon bl-collapse" + (p.size === "mini" ? " is-mini" : "")}
          aria-label={p.size === "mini" ? "Expand panel" : "Collapse panel"}
          onClick={() => p.onSize(p.size === "mini" ? "glance" : "mini")}
        >
          <Chevron />
        </button>
      </header>

      <main ref={panelRef} className={"bl-panel is-" + p.size} aria-label="Your trip">
        <button
          type="button"
          className="bl-handle"
          aria-label={p.size === "full" ? "Show less" : "Show more"}
          onPointerDown={(e) => {
            const h = panelRef.current?.offsetHeight ?? 0;
            drag.current = { y: e.clientY, h, moved: false };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || !panelRef.current) return;
            const dy = e.clientY - d.y;
            if (!d.moved && Math.abs(dy) < 6) return;
            d.moved = true;
            panelRef.current.classList.add("is-dragging");
            panelRef.current.style.height = `${Math.max(72, d.h - dy)}px`;
          }}
          onPointerUp={(e) => {
            const tapped = drag.current !== null && !drag.current.moved;
            endDrag(e);
            if (tapped) p.onSize(p.size === "glance" ? "full" : "glance");
          }}
          onPointerCancel={endDrag}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            p.onSize(p.size === "glance" ? "full" : "glance");
          }}
        >
          <span />
        </button>

        {p.size === "mini" ? (
          <button type="button" className="bl-mini" onClick={() => p.onSize("glance")}>
            <span>{p.tripLabel.to}</span>
            {winner && winner.min !== null ? (
              <strong>
                {winner.name} {winner.min} min, {winner.cost}
              </strong>
            ) : (
              <span>{p.commuteError ? "Trip unavailable" : "Checking…"}</span>
            )}
          </button>
        ) : (
          <div className="bl-body" ref={bodyRef}>
            {p.view !== "glance" ? (
              <>
                <button
                  type="button"
                  className="bl-back"
                  onClick={() => {
                    p.onView("glance");
                    p.onSize("glance");
                  }}
                >
                  <Chevron /> Back
                </button>
                {p.subview}
              </>
            ) : (
              <>
                <div className="bl-places" role="group" aria-label={hasPlaces ? "Saved places" : "Popular destinations"}>
                  {hasPlaces
                    ? p.savedPlaces.destinations.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          className="bl-chip"
                          aria-pressed={d.id === p.activePlaceId}
                          onClick={() => p.onPickSaved(d.id)}
                        >
                          <span aria-hidden="true">{d.icon}</span> {d.name}
                        </button>
                      ))
                    : p.quickPlaces.map((q) => (
                        <button
                          key={q.id}
                          type="button"
                          className="bl-chip"
                          aria-pressed={q.label === p.tripLabel.to}
                          onClick={() => p.onPickQuick(q)}
                        >
                          {q.shortLabel}
                        </button>
                      ))}
                  {hasPlaces && p.savedPlaces.home && (
                    <button type="button" className="bl-chip bl-chip-add" onClick={p.onAddPlace} aria-label="Add a place">
                      +
                    </button>
                  )}
                </div>

                <div className="bl-tripline">
                  <button
                    type="button"
                    className="bl-trip-edit"
                    aria-label={`${p.tripLabel.from} to ${p.tripLabel.to}. Change trip`}
                    onClick={() => {
                      p.onView("trip");
                      p.onSize("full");
                    }}
                  >
                    <span>{p.tripLabel.from}</span>
                    <i aria-hidden="true">to</i>
                    <span>{p.tripLabel.to}</span>
                    <em>Change</em>
                  </button>
                  <button type="button" className="bl-icon" aria-label="Swap direction" onClick={p.onSwap}>
                    <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 7h12l-3-3M16 13H4l3 3" />
                    </svg>
                  </button>
                </div>

                {verdict && p.commute ? (
                  <div className={"bl-verdict" + (p.commuteLoading ? " is-loading" : "")} aria-busy={p.commuteLoading}>
                    <div className="bl-verdict-head">
                      <div aria-live="polite">
                        <h1>{verdict.title}</h1>
                        <p>{verdict.reason}</p>
                      </div>
                      <a
                        className="bl-go"
                        href={getMapsGoUrl(p.commute.to, verdict.winner === "metro" ? "transit" : "drive")}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Start directions in your maps app"
                      >
                        Go
                      </a>
                    </div>
                    <div className="bl-lanes">
                      {verdict.lanes.map((l) => (
                        <button
                          key={l.key}
                          type="button"
                          className={
                            "bl-lane" +
                            (l.key === verdict.winner ? " is-best" : "") +
                            (l.muted ? " is-muted" : "")
                          }
                          aria-expanded={lane === l.key}
                          onClick={() => {
                            const opening = lane !== l.key;
                            setLane(opening ? l.key : null);
                            if (opening) p.onOpenLane(l.key);
                          }}
                        >
                          <span className="bl-lane-name">{l.name}</span>
                          <strong>
                            {l.min === null ? (
                              "–"
                            ) : (
                              <>
                                {l.min}
                                <small> min</small>
                              </>
                            )}
                          </strong>
                          <span className="bl-lane-cost">{l.cost}</span>
                          <Chevron />
                        </button>
                      ))}
                    </div>
                    {lane && <LaneDetail lane={lane} commute={p.commute} />}
                  </div>
                ) : p.commuteError ? (
                  <div className="bl-empty" role="alert">
                    <p>We couldn&apos;t compare this trip. Check the addresses or try again.</p>
                    <button type="button" className="bl-btn" onClick={p.onRetry}>
                      Try again
                    </button>
                  </div>
                ) : (
                  <div className="bl-verdict is-loading" aria-busy="true">
                    <div className="bl-verdict-head">
                      <div>
                        <h1>Comparing your options…</h1>
                        <p>Checking tolls, traffic, and Metro</p>
                      </div>
                    </div>
                    <div className="bl-lanes">
                      {["Express", "Free lanes", "Metro"].map((n) => (
                        <div key={n} className="bl-lane">
                          <span className="bl-lane-name">{n}</span>
                          <strong>–</strong>
                          <span className="bl-lane-cost">&nbsp;</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(!p.savedPlaces.home || !hasPlaces) && (
                  <button type="button" className="bl-setup" onClick={p.onAddPlace}>
                    {p.savedPlaces.home ? "Add Work or another place" : "Set your Home"} to check your
                    commute in one tap
                  </button>
                )}

                <TollStrip
                  tolls={p.tolls}
                  unavailable={p.tollsDown}
                  dirGroup={p.dirGroup}
                  onDirGroupChange={p.onDirGroupChange}
                  onFocusCorridor={p.onFocusCorridor}
                />

                <div className="bl-more">
                  {disclosure("metro", "Metro", p.metroSummary, p.metroDetail)}
                  {disclosure(
                    "roads",
                    "Roads",
                    roads,
                    <>
                      {p.traffic && p.traffic.counts.cameras + p.traffic.counts.incidents > 0 ? (
                        <>
                          <IncidentSummaryCard summary={p.traffic.summary} onSelectIncident={p.onSelectIncident} />
                          <button type="button" className="bl-btn" aria-pressed={p.showCameras} onClick={p.onToggleCameras}>
                            {p.showCameras ? "Hide traffic cameras" : "Show traffic cameras on the map"}
                          </button>
                        </>
                      ) : (
                        <p className="bl-note">Live road reports will appear here when they&apos;re back.</p>
                      )}
                    </>
                  )}
                  {disclosure(
                    "history",
                    "Toll history",
                    { text: "When prices peak", badge: null },
                    <TollHistoryChart dirGroup={p.dirGroup} onFocusCorridor={p.onFocusCorridor} />
                  )}
                </div>

                {p.commute && (
                  <footer className="bl-foot">
                    <span>Updated {p.commute.updatedAtET}</span>
                    <button type="button" className="bl-action" onClick={p.onShare}>
                      Share trip
                    </button>
                  </footer>
                )}
              </>
            )}
          </div>
        )}
      </main>
    </>
  );
}

function Chevron() {
  return (
    <svg className="bl-chev" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
    </svg>
  );
}
