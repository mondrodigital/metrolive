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
  score?: number;
}

const DMV_BOUNDS = {
  minLat: 38.45,
  maxLat: 39.38,
  minLon: -77.95,
  maxLon: -76.65,
};

const STATE_ABBR: Record<string, string> = {
  virginia: "VA",
  "district of columbia": "DC",
  maryland: "MD",
  "west virginia": "WV",
};

function abbrState(state?: string): string {
  if (!state) return "";
  const lower = state.trim().toLowerCase();
  return STATE_ABBR[lower] || (state.length === 2 ? state.toUpperCase() : state);
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 4000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    osm_id?: number;
    osm_key?: string;
    osm_value?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    city?: string;
    town?: string;
    village?: string;
    county?: string;
    state?: string;
    postcode?: string;
  };
}

function formatPhotonFeature(f: PhotonFeature, queryLower: string): GeocodeResult | null {
  const coords = f.geometry?.coordinates;
  const p = f.properties;
  if (!coords || coords.length < 2 || !p) return null;
  const [lon, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (
    lat < DMV_BOUNDS.minLat ||
    lat > DMV_BOUNDS.maxLat ||
    lon < DMV_BOUNDS.minLon ||
    lon > DMV_BOUNDS.maxLon
  ) {
    return null;
  }

  const streetLine = [p.housenumber, p.street].filter(Boolean).join(" ").trim();
  const city = p.city || p.town || p.village || p.county || "";
  const stateShort = abbrState(p.state);
  const zip = p.postcode ? p.postcode.split("-")[0] : "";
  const cityStateZip = [city, [stateShort, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  const hasPoiName = Boolean(p.name && p.name !== streetLine && p.name !== p.street);
  const shortLabel = hasPoiName ? p.name! : streetLine || p.name || city || "";
  if (!shortLabel) return null;

  const subtitle = hasPoiName
    ? [streetLine, cityStateZip].filter(Boolean).join(" · ") || "DMV Area"
    : cityStateZip || "DMV Area";

  const fullLabel =
    hasPoiName && streetLine
      ? `${p.name}, ${streetLine}${cityStateZip ? `, ${cityStateZip}` : ""}`
      : cityStateZip && !shortLabel.toLowerCase().includes(city.toLowerCase())
      ? `${shortLabel}, ${cityStateZip}`
      : shortLabel;

  let score = 50;
  if (p.housenumber && queryLower.startsWith(p.housenumber.toLowerCase())) score += 40;
  else if (p.housenumber) score += 15;
  if (hasPoiName && queryLower.includes(p.name!.toLowerCase().slice(0, 6))) score += 28;
  if (zip) score += 5;

  return {
    id: `photon-${p.osm_id || `${lat.toFixed(5)},${lon.toFixed(5)}`}`,
    label: fullLabel,
    shortLabel,
    subtitle,
    lat,
    lon,
    kind: "address",
    score,
  };
}

interface NominatimItem {
  place_id?: number;
  display_name: string;
  name?: string;
  lat: string;
  lon: string;
  class?: string;
  type?: string;
  address?: {
    house_number?: string;
    road?: string;
    amenity?: string;
    leisure?: string;
    shop?: string;
    building?: string;
    city?: string;
    town?: string;
    village?: string;
    hamlet?: string;
    suburb?: string;
    county?: string;
    state?: string;
    postcode?: string;
  };
}

function formatNominatimItem(item: NominatimItem, queryLower: string): GeocodeResult | null {
  const lat = Number(item.lat);
  const lon = Number(item.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (
    lat < DMV_BOUNDS.minLat ||
    lat > DMV_BOUNDS.maxLat ||
    lon < DMV_BOUNDS.minLon ||
    lon > DMV_BOUNDS.maxLon
  ) {
    return null;
  }

  const a = item.address || {};
  const streetLine = [a.house_number, a.road].filter(Boolean).join(" ").trim();
  const poiName = item.name || a.amenity || a.leisure || a.shop || a.building || "";
  const city = a.city || a.town || a.village || a.hamlet || a.suburb || a.county || "";
  const stateShort = abbrState(a.state);
  const zip = a.postcode ? a.postcode.split("-")[0] : "";
  const cityStateZip = [city, [stateShort, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  const hasPoiName = Boolean(poiName && poiName !== streetLine && poiName !== a.road && poiName !== a.house_number);
  const fallbackParts = item.display_name.split(",").map((s) => s.trim());
  const shortLabel = hasPoiName ? poiName : streetLine || fallbackParts[0] || "";
  if (!shortLabel) return null;

  const subtitle = hasPoiName
    ? [streetLine, cityStateZip].filter(Boolean).join(" · ") || fallbackParts.slice(1, 3).join(", ") || "DMV Area"
    : cityStateZip || fallbackParts.slice(1, 3).join(", ") || "DMV Area";

  const fullLabel =
    hasPoiName && streetLine
      ? `${poiName}, ${streetLine}${cityStateZip ? `, ${cityStateZip}` : ""}`
      : cityStateZip && !shortLabel.toLowerCase().includes(city.toLowerCase())
      ? `${shortLabel}, ${cityStateZip}`
      : fallbackParts.slice(0, 3).join(", ");

  let score = 54;
  if (a.house_number && queryLower.startsWith(a.house_number.toLowerCase())) score += 45;
  else if (a.house_number) score += 18;
  if (hasPoiName && queryLower.includes(poiName.toLowerCase().slice(0, 6))) score += 30;
  if (zip) score += 6;

  return {
    id: `nom-${item.place_id || `${lat.toFixed(5)},${lon.toFixed(5)}`}`,
    label: fullLabel,
    shortLabel,
    subtitle,
    lat,
    lon,
    kind: "address",
    score,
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
        { headers: { Accept: "application/json", "User-Agent": "MetroLiveDC/7.0" } },
        3500
      );
      if (res.ok) {
        const json = (await res.json()) as { features?: PhotonFeature[] };
        const first = (json.features || []).map((f) => formatPhotonFeature(f, "")).find(Boolean);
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
  const looksLikeStreet = /^\d+\s+/.test(q);
  const localHits: GeocodeResult[] = [];

  if (!looksLikeStreet) {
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
          score: 65,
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
          score: 70,
        });
      }
      if (localHits.length >= 6) break;
    }
  }

  // Query Photon AND Nominatim in parallel for fast, reliable street numbers + POIs across DMV
  const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(
    q
  )}&bbox=-77.90,38.48,-76.70,39.32&lat=38.88&lon=-77.22&limit=6`;

  const hasStateHint = /\b(va|virginia|dc|md|maryland|washington)\b/i.test(q);
  const nomQuery = hasStateHint ? q : q;
  const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=6&viewbox=-77.90,39.32,-76.70,38.48&bounded=1&q=${encodeURIComponent(
    nomQuery
  )}`;

  const [photonSettled, nomSettled] = await Promise.allSettled([
    fetchWithTimeout(
      photonUrl,
      { headers: { Accept: "application/json", "User-Agent": "MetroLiveDC/7.0" } },
      3600
    ).then((r) => (r.ok ? r.json() : null)),
    fetchWithTimeout(
      nomUrl,
      { headers: { Accept: "application/json", "User-Agent": "MetroLiveDC/7.0 (https://metro-live.mondro.workers.dev)" } },
      3800
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  const remoteHits: GeocodeResult[] = [];

  if (nomSettled.status === "fulfilled" && Array.isArray(nomSettled.value)) {
    for (const item of nomSettled.value as NominatimItem[]) {
      const formatted = formatNominatimItem(item, lower);
      if (formatted) remoteHits.push(formatted);
    }
  }

  if (photonSettled.status === "fulfilled" && photonSettled.value?.features) {
    for (const f of photonSettled.value.features as PhotonFeature[]) {
      const formatted = formatPhotonFeature(f, lower);
      if (formatted) remoteHits.push(formatted);
    }
  }

  // Sort remote hits by score descending (exact house numbers & POIs first)
  remoteHits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  const combined = looksLikeStreet ? [...remoteHits, ...localHits] : [...remoteHits, ...localHits.slice(0, 3)];
  const results: GeocodeResult[] = [];
  for (const r of combined) {
    // Deduplicate near-identical coordinates (~120m) or identical shortLabel+subtitle
    const dup = results.some(
      (existing) =>
        (Math.abs(existing.lat - r.lat) < 0.0012 && Math.abs(existing.lon - r.lon) < 0.0014) ||
        (existing.shortLabel.toLowerCase() === r.shortLabel.toLowerCase() &&
          existing.subtitle.toLowerCase() === r.subtitle.toLowerCase())
    );
    if (dup) continue;
    results.push({
      id: r.id,
      label: r.label,
      shortLabel: r.shortLabel,
      subtitle: r.subtitle,
      lat: r.lat,
      lon: r.lon,
      kind: r.kind,
    });
    if (results.length >= 7) break;
  }

  return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
}
