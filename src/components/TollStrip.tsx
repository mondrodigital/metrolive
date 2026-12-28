"use client";

import type { CorridorId } from "@/lib/toll-corridors";
import { formatPrice, heatColor, outageNote } from "@/lib/toll-format";
import type { CorridorStatus, TollsPayload } from "@/lib/tolls-service";

type DirGroup = "eb-nb" | "wb-sb";

interface TollStripProps {
  tolls: TollsPayload | null;
  unavailable: boolean;
  dirGroup: DirGroup;
  onDirGroupChange: (d: DirGroup) => void;
  onFocusCorridor: (id: CorridorId) => void;
}

interface Cell {
  id: CorridorId;
  name: string;
  dir: string;
  price: number | null;
  status: CorridorStatus;
}

function buildCells(tolls: TollsPayload, dirGroup: DirGroup): Cell[] {
  const find = (id: CorridorId) => tolls.corridors.find((c) => c.id === id);
  const cells: Cell[] = [];
  for (const [id, name] of [
    ["i66-outside", "I-66 Out"],
    ["i66-inside", "I-66 In"],
    ["i495", "I-495"],
  ] as const) {
    const c = find(id);
    if (!c) continue;
    const d = dirGroup === "eb-nb" ? c.ebOrNb : c.wbOrSb;
    cells.push({ id, name, dir: d.code, price: d.headlinePrice, status: d.status });
  }
  // I-95/395 runs one way at a time, so it ignores the direction switch.
  const c395 = find("i395");
  if (c395) {
    const rev = tolls.reversibleStatus?.direction ?? "SB";
    const d = rev === "NB" ? c395.ebOrNb : c395.wbOrSb;
    cells.push({
      id: "i395",
      name: "I-95/395",
      dir: rev === "REVERSING" ? "Switching" : `${rev} only`,
      price: rev === "REVERSING" ? null : d.headlinePrice,
      status: rev === "REVERSING" ? "closed" : d.status,
    });
  }
  return cells;
}

export default function TollStrip({
  tolls,
  unavailable,
  dirGroup,
  onDirGroupChange,
  onFocusCorridor,
}: TollStripProps) {
  return (
    <section className="bl-tolls" aria-label="Live Express Lane prices">
      <div className="bl-section-head">
        <h2>Express Lane prices</h2>
        <div className="bl-seg bl-seg-sm" role="group" aria-label="Direction">
          <button
            type="button"
            aria-pressed={dirGroup === "eb-nb"}
            onClick={() => onDirGroupChange("eb-nb")}
          >
            East/North
          </button>
          <button
            type="button"
            aria-pressed={dirGroup === "wb-sb"}
            onClick={() => onDirGroupChange("wb-sb")}
          >
            West/South
          </button>
        </div>
      </div>
      {tolls ? (
        <>
        <p className="bl-toll-note">For driving the full length of each road</p>
        <div className="bl-toll-grid">
          {buildCells(tolls, dirGroup).map((c) => {
            const known = c.price !== null && c.status !== "closed" && c.status !== "unavailable";
            return (
              <button
                key={c.id}
                type="button"
                className="bl-toll"
                onClick={() => onFocusCorridor(c.id)}
                aria-label={`${c.name} ${c.dir}, ${formatPrice(c.price, c.status)}. Show on map`}
              >
                <span className="bl-toll-name">{c.name}</span>
                <strong style={known ? { color: heatColor(c.price, c.status) } : undefined}>
                  {formatPrice(c.price, c.status)}
                </strong>
                <span className="bl-toll-dir">{c.dir}</span>
              </button>
            );
          })}
        </div>
        {outageNote(tolls.corridors) && <p className="bl-note">{outageNote(tolls.corridors)}</p>}
        </>
      ) : (
        <p className="bl-note">{unavailable ? "Live prices aren't available right now." : "Checking prices…"}</p>
      )}
    </section>
  );
}
