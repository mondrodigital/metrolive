"use client";

import React, { useEffect, useRef, useState } from "react";
import type { GeocodeResult } from "@/app/api/geocode/route";

export interface SelectedAddress {
  label: string;
  lat: number;
  lon: number;
}

interface AddressPickerProps {
  dotClass: "from" | "to";
  value: string;
  placeholder: string;
  ariaLabel: string;
  allowGps?: boolean;
  autoFocus?: boolean;
  onChange: (text: string) => void;
  onSelect: (addr: SelectedAddress) => void;
  rightSlot?: React.ReactNode;
}

export default function AddressPicker({
  dotClass,
  value,
  placeholder,
  ariaLabel,
  allowGps = false,
  autoFocus = false,
  onChange,
  onSelect,
  rightSlot,
}: AddressPickerProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [activeIdx, setActiveIdx] = useState<number>(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    const onDocDown = (e: Event) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDocDown);
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    const q = value.trim();
    const myId = ++reqIdRef.current;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { results?: GeocodeResult[] };
        if (reqIdRef.current === myId) {
          setResults(json.results || []);
          setActiveIdx(0);
        }
      } catch {
        // keep previous results
      } finally {
        if (reqIdRef.current === myId) setLoading(false);
      }
    }, q.length < 2 ? 40 : 220);
    return () => window.clearTimeout(timer);
  }, [value, open]);

  function commitSelection(item: GeocodeResult) {
    onChange(item.label);
    onSelect({ label: item.label, lat: item.lat, lon: item.lon });
    setOpen(false);
  }

  function handleUseGps() {
    if (!navigator.geolocation) return;
    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        let label = `My Location (${lat.toFixed(4)}, ${lon.toFixed(4)})`;
        try {
          const r = await fetch(`/api/geocode?lat=${lat}&lon=${lon}`, { cache: "no-store" });
          if (r.ok) {
            const j = (await r.json()) as { results?: GeocodeResult[] };
            if (j.results?.[0]?.label) label = j.results[0].label;
          }
        } catch {
          // keep fallback label
        }
        setGpsLoading(false);
        setOpen(false);
        onChange(label);
        onSelect({ label, lat, lon });
      },
      () => {
        setGpsLoading(false);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + results.length) % results.length);
    } else if (e.key === "Enter" && results[activeIdx]) {
      e.preventDefault();
      commitSelection(results[activeIdx]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div className="addr-picker-wrap" ref={wrapRef}>
      <div className="tolls-input-row">
        <span className={"tolls-dot " + dotClass} />
        <input
          className="tolls-input"
          autoFocus={autoFocus}
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={ariaLabel}
          autoComplete="off"
        />
        {loading && <span className="addr-spinner" aria-label="Searching" />}
        {allowGps && (
          <button
            type="button"
            className="addr-gps-btn"
            onClick={handleUseGps}
            disabled={gpsLoading}
            title="Use My Current Location"
            aria-label="Use My Current Location"
          >
            {gpsLoading ? "···" : "◎"}
          </button>
        )}
        {rightSlot}
      </div>

      {open && (results.length > 0 || loading) && (
        <div className="addr-dropdown" role="listbox" aria-label={ariaLabel + " suggestions"}>
          {loading && results.length === 0 ? (
            <div className="addr-dd-empty">
              <span className="addr-spinner inline" /> Searching addresses and places…
            </div>
          ) : (
            results.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === activeIdx}
                className={"addr-dd-item" + (idx === activeIdx ? " active" : "")}
                onPointerDown={(e) => {
                  e.preventDefault();
                  commitSelection(item);
                }}
                onClick={(e) => {
                  e.preventDefault();
                  commitSelection(item);
                }}
              >
                <span className={"addr-kind-tag kind-" + item.kind}>
                  {item.kind === "station" ? "M" : item.kind === "preset" ? "★" : "📍"}
                </span>
                <span className="addr-dd-text">
                  <strong>{item.shortLabel}</strong>
                  <small>{item.subtitle}</small>
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
