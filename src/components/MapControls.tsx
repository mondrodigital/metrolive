"use client";

import { useState } from "react";
import { VIVID_LINE_COLOR } from "@/lib/train-model";
import { LINE_META, LINE_ORDER, type LineCode } from "@/lib/types";

export type MapLayer = "trains" | "roads";
export type ThemePref = "auto" | "day" | "night";
export type Tilt = "top" | "3d" | "low";

interface MapControlsProps {
  layer: MapLayer;
  onLayer: (l: MapLayer) => void;
  onLocate: () => void;
  showCameras: boolean;
  onShowCameras: (v: boolean) => void;
  showIncidents: boolean;
  onShowIncidents: (v: boolean) => void;
  lines: Record<LineCode, boolean>;
  onLines: (next: Record<LineCode, boolean>) => void;
  affectedLines: Set<LineCode>;
  tilt: Tilt;
  onTilt: (t: Tilt) => void;
  orbiting: boolean;
  onOrbit: () => void;
  onRotate: (deg: number) => void;
  onNorth: () => void;
  onCity: () => void;
  onCore: () => void;
  onNova: () => void;
  theme: ThemePref;
  onTheme: (t: ThemePref) => void;
  onAbout: () => void;
  /** Options need room above the sheet on phones. */
  onOpenOptions: () => void;
}

/** Map-only controls. These never change what the panel shows. */
export default function MapControls(p: MapControlsProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="bl-map-controls">
      {open && (
        <div
          className="bl-map-options"
          role="dialog"
          aria-label="Map options"
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        >
          {p.layer === "trains" ? (
            <div className="bl-opt">
              <span>Lines</span>
              <div className="bl-lines">
                {LINE_ORDER.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={p.lines[c]}
                    aria-label={`${LINE_META[c].name} Line${p.affectedLines.has(c) ? ", has an alert" : ""}`}
                    style={{ background: VIVID_LINE_COLOR[c], color: LINE_META[c].text }}
                    onClick={() => p.onLines({ ...p.lines, [c]: !p.lines[c] })}
                  >
                    {LINE_META[c].name[0]}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="bl-opt">
              <span>Show</span>
              <div className="bl-seg">
                <button
                  type="button"
                  aria-pressed={p.showIncidents}
                  onClick={() => p.onShowIncidents(!p.showIncidents)}
                >
                  Incidents
                </button>
                <button
                  type="button"
                  aria-pressed={p.showCameras}
                  onClick={() => p.onShowCameras(!p.showCameras)}
                >
                  Cameras
                </button>
              </div>
            </div>
          )}
          <div className="bl-opt">
            <span>Go to</span>
            <div className="bl-seg">
              <button type="button" onClick={p.onCity}>Region</button>
              <button type="button" onClick={p.onCore}>Downtown</button>
              <button type="button" onClick={p.onNova}>NoVA</button>
            </div>
          </div>
          <div className="bl-opt">
            <span>Angle</span>
            <div className="bl-seg">
              {(["top", "3d", "low"] as const).map((t) => (
                <button key={t} type="button" aria-pressed={p.tilt === t} onClick={() => p.onTilt(t)}>
                  {t === "top" ? "Top" : t === "3d" ? "3D" : "Low"}
                </button>
              ))}
            </div>
          </div>
          <div className="bl-opt">
            <span>Rotate</span>
            <div className="bl-seg">
              <button type="button" aria-label="Rotate left" onClick={() => p.onRotate(-45)}>⟲</button>
              <button type="button" aria-label="Face north" onClick={p.onNorth}>N</button>
              <button type="button" aria-label="Rotate right" onClick={() => p.onRotate(45)}>⟳</button>
              <button type="button" aria-pressed={p.orbiting} onClick={p.onOrbit}>Orbit</button>
            </div>
          </div>
          <div className="bl-opt">
            <span>Theme</span>
            <div className="bl-seg">
              {(["auto", "day", "night"] as const).map((t) => (
                <button key={t} type="button" aria-pressed={p.theme === t} onClick={() => p.onTheme(t)}>
                  {t === "auto" ? "Auto" : t === "day" ? "Day" : "Night"}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="bl-action bl-about"
            onClick={() => {
              setOpen(false);
              p.onAbout();
            }}
          >
            About Bestlane
          </button>
        </div>
      )}
      <div className="bl-seg bl-layer" role="group" aria-label="Map shows">
        <button type="button" aria-pressed={p.layer === "trains"} onClick={() => p.onLayer("trains")}>
          Trains
        </button>
        <button type="button" aria-pressed={p.layer === "roads"} onClick={() => p.onLayer("roads")}>
          Roads
        </button>
      </div>
      <button type="button" className="bl-round" aria-label="Find the nearest station" onClick={p.onLocate}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path d="M17.8 2.2a1 1 0 0 0-1.08-.21l-14 5.5a1 1 0 0 0 .06 1.88l5.6 1.9 1.9 5.6a1 1 0 0 0 .93.68h.03a1 1 0 0 0 .92-.62l5.85-13.65a1 1 0 0 0-.21-1.08z" />
        </svg>
      </button>
      <button
        type="button"
        className="bl-round"
        aria-label="Map options"
        aria-expanded={open}
        onClick={() => {
          if (!open) p.onOpenOptions();
          setOpen(!open);
        }}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M3 6h7M14 6h3M3 14h3M10 14h7" />
          <circle cx="12" cy="6" r="2" />
          <circle cx="8" cy="14" r="2" />
        </svg>
      </button>
    </div>
  );
}
