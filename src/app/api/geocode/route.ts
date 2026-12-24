import { NextResponse } from "next/server";
import { PRESET_PLACES } from "@/lib/toll-corridors";
import { WMATA_STATIONS } from "@/lib/stations-index";

export const dynamic = "force-dynamic";

export interface GeocodeResult {
  id: string;
  label: string;
  shortLabel: string;
  subtitle: string;
  lat: number;
  lon: number;
  kind: "address" | "station" | "preset";
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 4500): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

function formatPhotonFeature(f: {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    osm_id?: number;
    name?: string;
    housenumber?: string;
    street?: string;
    city?: string;
    town?: string;
    county?: string;
    state?: string;
    postcode?: string;
  };
}): GeocodeResult | null {
  const coords = f.geometry?.coordinates;
  const p = f.properties;
  if (!coords || coords.length < 2 || !p) return null;
  const [lon, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  // Filter to DMV bounding box
  if (lat < 38.45 || lat > 39.38 || lon < -77.95 || lon > -76.65) return null;

  const streetLine = [p.housenumber, p.street].filter(Boolean).join(" ").trim();
  const primary = streetLine || p.name || p.city || p.town || "";
  if (!primary) return null;
  const city = p.city || p.town || p.county || "";
  const stateShort =
    p.state === "Virginia"
      ? "VA"
      : p.state === "District of Columbia"
      ? "DC"
      : p.state === "Maryland"
      ? "MD"
      : p.state || "";
  const loc = [city, stateShort].filter(Boolean).join(", ");
  const fullLabel = loc && !primary.toLowerCase().includes(city.toLowerCase()) ? `${primary}, ${loc}` : primary;
  const shortLabel = p.name && streetLine && p.name !== streetLine ? p.name : primary;
  const subtitle = p.name && streetLine && p.name !== streetLine ? `${streetLine}${loc ? ` · ${loc}` : ""}` : loc || "DMV Area";

  return {
    id: `photon-${p.osm_id || `${lat.toFixed(4)},${lon.toFixed(4)}`}`,
    label: fullLabel,
    shortLabel,
    subtitle,
    lat,
    lon,
    kind: "address",
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  const revLat = url.searchParams.get("lat");
  const revLon = url.searchParams.get("lon");

  // Reverse geocoding for "Use My Location"
  if (revLat && revLon) {
    const lat = Number(revLat);
    const lon = Number(revLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return NextResponse.json({ results: [] }, { status: 400 });
    }
    try {
      const res = await fetchWithTimeout(
        `https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}`,
        { headers: { Accept: "application/json", "User-Agent": "MetroLiveDC/6.0" } },
        4000
      );
      if (res.ok) {
        const json = (await res.json()) as { features?: Array<Parameters<typeof formatPhotonFeature>[0]> };
        const first = (json.features || []).map(formatPhotonFeature).find(Boolean);
        if (first) {
          return NextResponse.json({ results: [{ ...first, lat, lon }] }, { headers: { "Cache-Control": "no-store" } });
        }
      }
    } catch {
      // fallback below
    }
    return NextResponse.json(
      {
        results: [
          {
            id: "gps-current",
            label: `My Location (${lat.toFixed(4)}, ${lon.toFixed(4)})`,
            shortLabel: "My Location",
            subtitle: "Current GPS position",
            lat,
            lon,
            kind: "address",
          } satisfies GeocodeResult,
        ],
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  if (q.length < 2) {
    const defaults: GeocodeResult[] = PRESET_PLACES.slice(0, 6).map((p) => ({
      id: `preset-${p.id}`,
      label: p.label,
      shortLabel: p.shortLabel,
      subtitle: "Quick area",
      lat: p.lat,
      lon: p.lon,
      kind: "preset",
    }));
    return NextResponse.json({ results: defaults }, { headers: { "Cache-Control": "no-store" } });
  }

  const lower = q.toLowerCase();
  const localHits: GeocodeResult[] = [];

  for (const p of PRESET_PLACES) {
    if (p.label.toLowerCase().includes(lower) || p.shortLabel.toLowerCase().includes(lower)) {
      localHits.push({
        id: `preset-${p.id}`,
        label: p.label,
        shortLabel: p.shortLabel,
        subtitle: "Quick area",
        lat: p.lat,
        lon: p.lon,
        kind: "preset",
      });
    }
  }

  for (const st of WMATA_STATIONS) {
    if (st.name.toLowerCase().includes(lower)) {
      localHits.push({
        id: `station-${st.code}`,
        label: `${st.name} Metro`,
        shortLabel: st.name,
        subtitle: `WMATA Station · ${st.lineCodes.join("/")}`,
        lat: st.lat,
        lon: st.lon,
        kind: "station",
      });
    }
    if (localHits.length >= 6) break;
  }

  const remoteHits: GeocodeResult[] = [];
  // 1. Photon (fast, free OSM autocomplete biased to DMV)
  try {
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&bbox=-77.78,38.58,-76.82,39.24&lat=38.89&lon=-77.15&limit=6`;
    const res = await fetchWithTimeout(photonUrl, {
      headers: { Accept: "application/json", "User-Agent": "MetroLiveDC/6.0" },
    });
    if (res.ok) {
      const json = (await res.json()) as { features?: Array<Parameters<typeof formatPhotonFeature>[0]> };
      for (const f of json.features || []) {
        const item = formatPhotonFeature(f);
        if (item) remoteHits.push(item);
      }
    }
  } catch {
    // fall through to Nominatim
  }

  // 2. Nominatim fallback if Photon yielded no hits
  if (remoteHits.length === 0) {
    try {
      const nomQ = lower.includes("va") || lower.includes("dc") || lower.includes("md") ? q : `${q}, DC Metro`;
      const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=5&viewbox=-77.78,39.24,-76.82,38.58&bounded=1&q=${encodeURIComponent(nomQ)}`;
      const res = await fetchWithTimeout(nomUrl, {
        headers: { "User-Agent": "MetroLiveDC/6.0 (https://metro-live.mondro.workers.dev)" },
      });
      if (res.ok) {
        const arr = (await res.json()) as Array<{ place_id?: number; display_name: string; lat: string; lon: string }>;
        for (const item of arr) {
          const lat = Number(item.lat);
          const lon = Number(item.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const parts = item.display_name.split(",").map((s) => s.trim());
          const shortLabel = parts.slice(0, 2).join(", ");
          remoteHits.push({
            id: `nom-${item.place_id || `${lat.toFixed(4)},${lon.toFixed(4)}`}`,
            label: parts.slice(0, 3).join(", "),
            shortLabel,
            subtitle: parts.slice(2, 4).join(", ") || "DMV Area",
            lat,
            lon,
            kind: "address",
          });
        }
      }
    } catch {
      // keep local hits
    }
  }

  // Merge remote address hits first when query looks like an address (starts with a number), otherwise local + remote
  const looksLikeStreet = /^\d+\s+/.test(q);
  const combined = looksLikeStreet ? [...remoteHits, ...localHits] : [...localHits.slice(0, 3), ...remoteHits];
  const seen = new Set<string>();
  const results: GeocodeResult[] = [];
  for (const r of combined) {
    const key = `${r.label.toLowerCase()}-${r.lat.toFixed(3)}-${r.lon.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(r);
    if (results.length >= 7) break;
  }

  return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
}
