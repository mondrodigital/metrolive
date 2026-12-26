import { bearing, haversine } from "@/lib/geo";

export interface ParkingOption {
  id: string;
  name: string;
  kind: "Garage" | "Lot";
  lat: number;
  lon: number;
  walkMin: number;
  spaces: number | null;
  /** Null when the listing doesn't say. */
  paid: boolean | null;
}

export interface ParkingPayload {
  options: ParkingOption[];
  /** False when the garage list couldn't be reached, which is different from none nearby. */
  available: boolean;
}

export interface ParkingElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

// The first refuses requests from our host but answers phones. The second answers both, and is busy at times.
const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
const TRIES = 4;
const RADIUS_M = 800;

const CLOSED_TO_PUBLIC = /^(private|no|permit|residents|employees|delivery|military|students|staff)$/;
const GARAGE = /^(multi-storey|underground|garage)$/;

/** Garages and lots near a point, closest first, from OpenStreetMap. Works on the server and in the browser. Null when no list answers. */
export async function findParking(lat: number, lon: number, tried: string[] = []): Promise<ParkingOption[] | null> {
  const dLat = RADIUS_M / 110_540;
  const dLon = RADIUS_M / (111_320 * Math.cos((lat * Math.PI) / 180));
  const box = `(${[lat - dLat, lon - dLon, lat + dLat, lon + dLon].map((n) => n.toFixed(5)).join(",")})`;
  const query = `[out:json][timeout:6];(nwr${box}[amenity=parking];node${box}[amenity=parking_entrance];);out center tags 400;`;
  const ask = async (url: string): Promise<ParkingElement[]> => {
    try {
      const r = await fetch(url, {
        method: "POST",
        // Browsers set their own User-Agent and ignore this one
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Bestlane/1.0 (https://metro-live.mondro.workers.dev)" },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(9000),
        cache: "no-store",
      });
      if (!r.ok) throw new Error(String(r.status));
      return ((await r.json()) as { elements?: ParkingElement[] }).elements ?? [];
    } catch (e) {
      tried.push(`${new URL(url).host} ${e instanceof Error ? `${e.name} ${e.message}` : "failed"}`);
      throw e;
    }
  };
  // Either server has the same list, and each one is busy at times
  const askAgain = async (url: string): Promise<ParkingElement[]> => {
    for (let n = 1; ; n++) {
      try {
        return await ask(url);
      } catch (e) {
        const busy = e instanceof Error && /^(429|504)$/.test(e.message);
        if (!busy || n === TRIES) throw e;
        await new Promise((done) => setTimeout(done, 500 * n));
      }
    }
  };
  const elements = await Promise.any(SERVERS.map(askAgain)).catch(() => null);
  return elements && nearest(elements, [lon, lat]);
}

function compass(from: [number, number], to: [number, number]): string {
  const names = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
  return names[Math.round(bearing(from, to) / 45) % 8];
}

function toOption(e: ParkingElement, dest: [number, number]): (ParkingOption & { named: boolean }) | null {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  if (lat === undefined || lon === undefined) return null;
  if (CLOSED_TO_PUBLIC.test(t.access ?? "") || /^(street_side|lane|on_kerb|half_on_kerb)$/.test(t.parking ?? "")) return null;
  if (haversine([lon, lat], dest) > RADIUS_M) return null;
  const garage = GARAGE.test(t.parking ?? "");
  const paid = t.fee ? t.fee !== "no" : null;
  // Unmarked lots are mostly private ones that belong to a building
  if (!garage && !(paid || t.name || t.access === "yes")) return null;
  const kind = garage ? "Garage" : "Lot";
  const street = t["addr:street"] && [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  const known = t.name ?? (t.operator ? `${t.operator} ${kind.toLowerCase()}` : street);
  const meters = haversine([lon, lat], dest);
  return {
    id: `${e.type}${e.id}`,
    name: known ?? `${kind} to the ${compass(dest, [lon, lat])}`,
    named: !!known,
    kind,
    lat,
    lon,
    // City blocks make the walk longer than a straight line
    walkMin: Math.max(1, Math.round((meters * 1.3) / 80)),
    spaces: /^\d+$/.test(t.capacity ?? "") ? Number(t.capacity) : null,
    paid,
  };
}

/** Garages and lots within walking distance of a point, closest first. */
export function nearest(elements: ParkingElement[], dest: [number, number]): ParkingOption[] {
  const found = elements.flatMap((e) => toOption(e, dest) ?? []);
  // A garage and its entrances are listed separately: keep the one with a name
  found.sort((a, b) => Number(b.named) - Number(a.named) || a.walkMin - b.walkMin);
  const kept: typeof found = [];
  for (const o of found) {
    const twin = kept.some((k) => {
      const m = haversine([k.lon, k.lat], [o.lon, o.lat]);
      return m < 70 || (m < 250 && k.named && k.name === o.name);
    });
    if (!twin) kept.push(o);
  }
  return kept
    // Up to two extra minutes of walking for a garage you can find by name
    .sort((a, b) => a.walkMin + (a.named ? 0 : 2) - (b.walkMin + (b.named ? 0 : 2)))
    .slice(0, 12)
    .map((o): ParkingOption => ({
      id: o.id, name: o.name, kind: o.kind, lat: o.lat, lon: o.lon, walkMin: o.walkMin, spaces: o.spaces, paid: o.paid,
    }));
}
