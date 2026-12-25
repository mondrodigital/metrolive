"use client";

import React, { useEffect, useRef } from "react";
import { CITY } from "@/lib/city";
import { CarIcon, Chevron, PlusIcon, RouteIcon, SearchIcon, TrainIcon } from "./icons";

/** mini: one line. glance: what matters now. full: room for details. */
export type SheetSize = "mini" | "glance" | "full";
/** home: the current tab. The rest cover it until the person goes back. */
export type PanelView = "home" | "route" | "trip" | "search";
export type Tab = "routes" | "roads" | "metro";

const SIZES: SheetSize[] = ["mini", "glance", "full"];
const TABS = [
  { id: "routes", label: "Routes", Icon: RouteIcon },
  { id: "roads", label: "Roads", Icon: CarIcon },
  { id: "metro", label: "Metro", Icon: TrainIcon },
] as const;

interface GlancePanelProps {
  size: SheetSize;
  onSize: (s: SheetSize) => void;
  tab: Tab;
  onTab: (t: Tab) => void;
  /** Tabs with something the person should know about. */
  attention: Partial<Record<Tab, string>>;
  view: PanelView;
  onBack: () => void;
  onSearch: () => void;
  onAddPlace: () => void;
  /** The collapsed panel's single line. */
  mini: { label: string; value: string };
  /** Scroll back to the top whenever this changes. */
  scrollKey: string;
  children: React.ReactNode;
}

export default function GlancePanel(p: GlancePanelProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; h: number; moved: boolean } | null>(null);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [p.scrollKey]);

  function endDrag(e: React.PointerEvent) {
    const d = drag.current;
    drag.current = null;
    if (!d || !panelRef.current) return;
    panelRef.current.style.height = "";
    panelRef.current.classList.remove("is-dragging");
    if (!d.moved) return;
    const dy = e.clientY - d.y;
    const step = Math.abs(dy) < 30 ? 0 : dy < 0 ? 1 : -1;
    p.onSize(SIZES[Math.max(0, Math.min(2, SIZES.indexOf(p.size) + step))]);
  }

  const searchLabel = p.tab === "metro" ? "Search stations and trains" : "Search for a place";

  return (
    <main ref={panelRef} className={"bl-panel is-" + p.size}>
      <button
        type="button"
        className="bl-handle"
        aria-label={p.size === "full" ? "Show less" : "Show more"}
        onPointerDown={(e) => {
          drag.current = { y: e.clientY, h: panelRef.current?.offsetHeight ?? 0, moved: false };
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

      <header className="bl-header">
        <span className="bl-brand">
          Bestlane <span className="bl-city">{CITY.tag}</span>
        </span>
        <button type="button" className="bl-circle" aria-label="Add a place" onClick={p.onAddPlace}>
          <PlusIcon />
        </button>
        <button
          type="button"
          className={"bl-circle bl-collapse" + (p.size === "mini" ? " is-mini" : "")}
          aria-label={p.size === "mini" ? "Expand panel" : "Collapse panel"}
          onClick={() => p.onSize(p.size === "mini" ? "glance" : "mini")}
        >
          <Chevron />
        </button>
      </header>

      {p.size === "mini" ? (
        <button type="button" className="bl-mini" onClick={() => p.onSize("glance")}>
          <span>{p.mini.label}</span>
          <strong>{p.mini.value}</strong>
        </button>
      ) : (
        <>
          <div className="bl-body" ref={bodyRef}>
            {(p.view === "trip" || p.view === "search") && (
              <button type="button" className="bl-back" onClick={p.onBack}>
                <Chevron /> Back
              </button>
            )}
            {p.children}
          </div>
          <nav className="bl-nav" aria-label="Main">
            <div className="bl-tabs">
              {TABS.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-current={p.tab === id ? "page" : undefined}
                  aria-label={p.attention[id] ? `${label}, ${p.attention[id]}` : label}
                  onClick={() => p.onTab(id)}
                >
                  <Icon size={20} />
                  {label}
                  {p.attention[id] && <i className="bl-dot" />}
                </button>
              ))}
            </div>
            <button type="button" className="bl-search-btn" aria-label={searchLabel} onClick={p.onSearch}>
              <SearchIcon size={20} />
            </button>
          </nav>
        </>
      )}
    </main>
  );
}
