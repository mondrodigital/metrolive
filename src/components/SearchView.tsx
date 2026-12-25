"use client";

import type { RefObject } from "react";
import { VIVID_LINE_COLOR } from "@/lib/train-model";
import { LINE_META, type LineCode, type Station } from "@/lib/types";

export interface SearchTrain {
  id: string;
  line: LineCode;
  destination: string;
  cars: number;
  lon: number;
  lat: number;
}

export type SearchResult =
  | { kind: "train"; label: string; train: SearchTrain }
  | { kind: "station" | "hood"; label: string; station: Station };

function Badges({ codes }: { codes: LineCode[] }) {
  return (
    <span className="station-marker-badges">
      {codes.map((c) => (
        <span
          key={c}
          className="mini-badge"
          style={{ background: VIVID_LINE_COLOR[c], color: LINE_META[c].text }}
        >
          {LINE_META[c].name[0]}
        </span>
      ))}
    </span>
  );
}

interface SearchViewProps {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  results: SearchResult[];
  suggested: Station[];
  onQuery: (q: string) => void;
  onPickStation: (s: Station) => void;
  onPickTrain: (t: SearchTrain) => void;
}

export default function SearchView({
  inputRef,
  query,
  results,
  suggested,
  onQuery,
  onPickStation,
  onPickTrain,
}: SearchViewProps) {
  const empty = query.trim().length === 0;
  const items: SearchResult[] = empty
    ? suggested.map((station) => ({ kind: "station", label: station.name, station }))
    : results;

  return (
    <div className="bl-search">
      <input
        ref={inputRef}
        className="bl-input"
        type="search"
        placeholder="Station, neighborhood, or train number"
        aria-label="Search stations, neighborhoods, and trains"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
      />
      {empty && <h2 className="bl-sub-title">Popular stations</h2>}
      <div className="bl-list">
        {items.map((item) =>
          item.kind === "train" ? (
            <button
              key={"train-" + item.train.id}
              type="button"
              className="bl-list-item"
              onClick={() => onPickTrain(item.train)}
            >
              <span>
                {item.label}
                <small>
                  to {item.train.destination}, {item.train.cars} cars
                </small>
              </span>
              <Badges codes={[item.train.line]} />
            </button>
          ) : (
            <button
              key={item.kind + item.label + item.station.code}
              type="button"
              className="bl-list-item"
              onClick={() => onPickStation(item.station)}
            >
              <span>
                {item.label}
                {item.label !== item.station.name && <small>near {item.station.name}</small>}
              </span>
              <Badges codes={item.station.lineCodes} />
            </button>
          )
        )}
      </div>
      {!empty && items.length === 0 && (
        <p className="bl-note">No matches. Try a station name or a train number like 304.</p>
      )}
    </div>
  );
}
