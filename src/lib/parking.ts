import { haversine } from "@/lib/geo";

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

interface Element {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
const RADIUS_M = 800;

const CLOSED_TO_PUBLIC = /^(private|no|permit|residents|employees|delivery|military|students|staff)$/;
const GARAGE = /^(multi-storey|underground|garage)$/;

/** Garages and lots near a point, closest first, from OpenStreetMap. Works on the server and in the browser. Null when no list answers. */
export async function findParking(lat: number, lon: number, tried: string[] = []): Promise<ParkingOption[] | null> {
  const near = `(around:${RADIUS_M},${lat},${lon})`;
  const query = `[out:json][timeout:8];(nwr${near}[amenity=parking];node${near}[amenity=parking_entrance];);out center tags 250;`;
  const ask = async (url: string): Promise<Element[]> => {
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
      return ((await r.json()) as { elements?: Element[] }).elements ?? [];
    } catch (e) {
      tried.push(`${new URL(url).host} ${e instanceof Error ? `${e.name} ${e.message}` : "failed"}`);
      throw e;
    }
  };
  // Either server has the same list, and each one is busy at times
  const elements = await Promise.any(SERVERS.map(ask)).catch(() => null);
  return elements && nearest(elements, [lon, lat]);
}

function toOption(e: Element, dest: [number, number]): (ParkingOption & { named: boolean }) | null {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  if (lat === undefined || lon === undefined) return null;
  if (CLOSED_TO_PUBLIC.test(t.access ?? "") || /^(street_side|lane|on_kerb|half_on_kerb)$/.test(t.parking ?? "")) return null;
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
    name: known ?? `Parking ${kind.toLowerCase()}`,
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

function nearest(elements: Element[], dest: [number, number]): ParkingOption[] {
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
    .sort((a, b) => a.walkMin - b.walkMin || Number(b.named) - Number(a.named))
    .slice(0, 12)
    .map((o): ParkingOption => ({
      id: o.id, name: o.name, kind: o.kind, lat: o.lat, lon: o.lon, walkMin: o.walkMin, spaces: o.spaces, paid: o.paid,
    }));
}
