import { NextResponse } from "next/server";
import { haversine } from "@/lib/geo";

export const dynamic = "force-dynamic";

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

// Shared public services: ask one at a time and remember the answers for a day
const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
const RADIUS_M = 800;
const CACHE_MS = 24 * 3_600_000;
const cache = new Map<string, { at: number; options: ParkingOption[] }>();

const CLOSED_TO_PUBLIC = /^(private|no|permit|residents|employees|delivery|military|students|staff)$/;
const GARAGE = /^(multi-storey|underground|garage)$/;

async function ask(lat: number, lon: number, tried: string[]): Promise<Element[] | null> {
  const near = `(around:${RADIUS_M},${lat},${lon})`;
  const query = `[out:json][timeout:8];(nwr${near}[amenity=parking];node${near}[amenity=parking_entrance];);out center tags 250;`;
  for (const url of SERVERS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Bestlane/1.0" },
        body: "data=" + encodeURIComponent(query),
        signal: ctrl.signal,
        cache: "no-store",
      });
      if (r.ok) return ((await r.json()) as { elements?: Element[] }).elements ?? [];
      tried.push(`${new URL(url).host} ${r.status}`);
    } catch (e) {
      tried.push(`${new URL(url).host} ${e instanceof Error ? e.name : "failed"}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return askPhoton(lat, lon, tried);
}

/** A simpler list, with names and addresses but no fees or space counts. */
async function askPhoton(lat: number, lon: number, tried: string[]): Promise<Element[] | null> {
  try {
    const r = await fetch(
      `https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&radius=0.8&limit=50&osm_tag=amenity:parking`,
      { headers: { "User-Agent": "Bestlane/1.0" }, signal: AbortSignal.timeout(5000), cache: "no-store" }
    );
    tried.push(`photon ${r.status}`);
    if (!r.ok) return null;
    const { features = [] } = (await r.json()) as {
      features?: Array<{
        geometry: { coordinates: [number, number] };
        properties: { osm_id: number; name?: string; street?: string; housenumber?: string };
      }>;
    };
    return features.map(({ geometry, properties: p }) => ({
      type: "photon",
      id: p.osm_id,
      lon: geometry.coordinates[0],
      lat: geometry.coordinates[1],
      tags: {
        access: "yes",
        ...(p.name && { name: p.name }),
        ...(p.street && { "addr:street": p.street }),
        ...(p.housenumber && { "addr:housenumber": p.housenumber }),
      },
    }));
  } catch (e) {
    tried.push(`photon ${e instanceof Error ? e.name : "failed"}`);
    return null;
  }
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

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const lat = Number(q.get("lat"));
  const lon = Number(q.get("lon"));
  if (!q.get("lat") || !q.get("lon") || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !Number.isFinite(lat + lon)) {
    return NextResponse.json({ error: "lat and lon are required" }, { status: 400 });
  }
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json({ options: hit.options, available: true } satisfies ParkingPayload);
  }
  const tried: string[] = [];
  const elements = await ask(lat, lon, tried);
  if (tried.length) console.warn("parking list", tried.join(", "));
  if (!elements) return NextResponse.json({ options: [], available: false } satisfies ParkingPayload);

  const found = elements.flatMap((e) => toOption(e, [lon, lat]) ?? []);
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
  const options = kept
    .sort((a, b) => a.walkMin - b.walkMin || Number(b.named) - Number(a.named))
    .slice(0, 12)
    .map((o): ParkingOption => ({
      id: o.id, name: o.name, kind: o.kind, lat: o.lat, lon: o.lon, walkMin: o.walkMin, spaces: o.spaces, paid: o.paid,
    }));
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), options });
  return NextResponse.json({ options, available: true, ...(q.has("why") && { tried }) }, { headers: { "x-parking-source": tried.join(", ") || "primary" } });
}
