"use client";

import React, { useState } from "react";
import type { CommutePayload } from "@/app/api/commute/route";
import {
  getMapsGoUrl,
  getTollStatusBadge,
  type SavedPlacesStore,
} from "@/lib/saved-places";

interface QuickGlanceStripProps {
  savedPlaces: SavedPlacesStore;
  commute: CommutePayload | null;
  commuteLoading: boolean;
  reversed: boolean;
  hudOpen: boolean;
  onSelectDest: (destId: string) => void;
  onToggleReverse: () => void;
  onOpenCompare: () => void;
}

export default function QuickGlanceStrip({
  savedPlaces,
  commute,
  commuteLoading,
  reversed,
  hudOpen,
  onSelectDest,
  onToggleReverse,
  onOpenCompare,
}: QuickGlanceStripProps) {
  const [collapsed, setCollapsed] = useState(false);

  const hasSavedSetup = Boolean(savedPlaces.home && savedPlaces.destinations.length > 0);
  const activeDest =
    savedPlaces.destinations.find((d) => d.id === savedPlaces.activeDestId) ||
    savedPlaces.destinations[0] ||
    null;

  // Compact 1-line setup pill when user hasn't saved Home + a destination yet
  if (!hasSavedSetup) {
    return (
      <div className={"quick-glance-wrap setup-only" + (hudOpen ? " hud-shifted" : "")}>
        <button
          type="button"
          className="qg-setup-pill"
          onClick={onOpenCompare}
          title="Save Home, Work, Gym & common places for 1-tap commute glances"
        >
          <span className="qg-setup-dot" />
          <span>+ Set Home &amp; Places</span>
        </button>
      </div>
    );
  }

  const ws = commute?.widgetSummary;
  const winner = ws?.winner ?? "free-drive";
  const tollBadge = getTollStatusBadge(commute?.express?.totalToll ?? null);

  const winnerSummary = (() => {
    if (!commute || !ws) return null;
    if (winner === "metro") {
      return {
        icon: "🚇",
        mode: "Metro",
        mins: ws.metroTotalMin,
        cost: `$${ws.metroCost.toFixed(2)}`,
        tone: "metro" as const,
      };
    }
    if (winner === "express") {
      return {
        icon: "⚡",
        mode: "Express",
        mins: ws.expressDriveMin,
        cost: ws.expressToll ? `$${ws.expressToll.toFixed(2)}` : "$0",
        tone: "express" as const,
      };
    }
    return {
      icon: "🚗",
      mode: "Free",
      mins: ws.freeDriveMin,
      cost: "$0",
      tone: "free" as const,
    };
  })();

  const goTarget = reversed ? savedPlaces.home : activeDest;
  const goUrl = goTarget
    ? getMapsGoUrl(goTarget, winner === "metro" ? "transit" : "drive")
    : "#";

  if (collapsed) {
    return (
      <div className={"quick-glance-wrap collapsed" + (hudOpen ? " hud-shifted" : "")}>
        <button
          type="button"
          className="qg-collapsed-pill"
          onClick={() => setCollapsed(false)}
          title="Expand quick-glance commutes"
        >
          <span>{activeDest?.icon || "📍"}</span>
          <strong>{activeDest?.name || "Commute"}</strong>
          {winnerSummary && (
            <span className="qg-collapsed-meta">
              · {winnerSummary.mode} {winnerSummary.mins}m
            </span>
          )}
          <span className="qg-chev">▾</span>
        </button>
      </div>
    );
  }

  return (
    <section
      className={"quick-glance-wrap" + (hudOpen ? " hud-shifted" : "")}
      aria-label="Quick-glance saved commutes"
    >
      <div className="qg-card">
        {/* Row 1: 1-tap place pills + swap + collapse */}
        <div className="qg-top-row">
          <div className="qg-pills" role="tablist" aria-label="Saved destinations">
            {savedPlaces.destinations.map((dest) => {
              const isActive = dest.id === activeDest?.id;
              return (
                <button
                  key={dest.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={"qg-place-pill" + (isActive ? " active" : "")}
                  onClick={() => onSelectDest(dest.id)}
                  title={dest.label}
                >
                  <span className="qg-place-icon">{dest.icon}</span>
                  <span>{dest.name}</span>
                </button>
              );
            })}
          </div>
          <div className="qg-top-actions">
            <button
              type="button"
              className={"qg-icon-btn" + (reversed ? " active" : "")}
              onClick={onToggleReverse}
              title={
                reversed
                  ? `Showing ${activeDest?.name || "Dest"} → Home (tap to swap)`
                  : `Showing Home → ${activeDest?.name || "Dest"} (tap to swap)`
              }
              aria-label="Swap commute direction"
            >
              ⇄
            </button>
            <button
              type="button"
              className="qg-icon-btn"
              onClick={() => setCollapsed(true)}
              title="Minimize commute strip"
              aria-label="Minimize commute strip"
            >
              ▴
            </button>
          </div>
        </div>

        {/* Row 2: Crisp 1-line live verdict + Go + Details */}
        <div className="qg-verdict-row">
          <button
            type="button"
            className="qg-verdict-main"
            onClick={onOpenCompare}
            title="Open full door-to-door breakdown"
          >
            {commuteLoading && !winnerSummary ? (
              <span className="qg-loading">Checking live commute…</span>
            ) : winnerSummary ? (
              <>
                <span className={"qg-mode-tag tone-" + winnerSummary.tone}>
                  {winnerSummary.icon} {winnerSummary.mode}
                </span>
                <strong className="qg-stat">
                  {winnerSummary.mins}m · {winnerSummary.cost}
                </strong>
                {tollBadge && (
                  <span className={"qg-toll-badge tone-" + tollBadge.tone}>
                    {tollBadge.label}
                  </span>
                )}
                {ws && !ws.metroPractical && (
                  <span className="qg-drive-only">Drive only</span>
                )}
                <span className="qg-dir-mini">
                  {reversed ? `${activeDest?.name} → Home` : `Home → ${activeDest?.name}`}
                </span>
              </>
            ) : (
              <span className="qg-loading">Tap to compare {activeDest?.name}</span>
            )}
          </button>

          <div className="qg-verdict-actions">
            {goTarget && (
              <a
                href={goUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="qg-go-btn"
                title={`Navigate to ${reversed ? "Home" : activeDest?.name}`}
              >
                Go
              </a>
            )}
            <button
              type="button"
              className="qg-expand-btn"
              onClick={onOpenCompare}
              title="Open full Commute panel"
              aria-label="Open full Commute panel"
            >
              ↗
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
