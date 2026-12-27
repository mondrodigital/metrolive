"use client";

import { useEffect, useState } from "react";
import { findParking, type ParkingPayload } from "@/lib/parking";

async function load(lat: number, lon: number): Promise<ParkingPayload> {
  try {
    const r = await fetch(`/api/parking?lat=${lat}&lon=${lon}`);
    const d = r.ok ? ((await r.json()) as ParkingPayload) : null;
    if (d?.available) return d;
  } catch {
    // Fall through and ask from here
  }
  const options = await findParking(lat, lon).catch(() => null);
  return { options: options ?? [], available: options !== null };
}

/** Garages and lots near a destination. Null until they're known. */
export function useParking(dest: { lat: number; lon: number } | null): ParkingPayload | null {
  const key = dest ? `${dest.lat},${dest.lon}` : null;
  const [found, setFound] = useState<{ key: string; data: ParkingPayload } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const [lat, lon] = key.split(",").map(Number);
    void load(lat, lon).then((data) => live && setFound({ key, data }));
    return () => {
      live = false;
    };
  }, [key]);
  return found && found.key === key ? found.data : null;
}
