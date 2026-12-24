import { NextResponse } from "next/server";
import { haversine } from "@/lib/geo";
import {
  CORRIDOR_GEOMETRY,
  GANTRIES_66_OUT,
  OD_395_PAIRS,
  OD_495_PAIRS,
  OD_95_PAIRS,
  PRESET_PLACES,
  type CorridorId,
} from "@/lib/toll-corridors";
import { getLiveTolls, type CorridorStatus } from "@/lib/tolls-service";
import { getLiveTraffic, type TrafficIncident } from "@/lib/traffic-service";
import { WMATA_STATIONS, type SlimStation } from "@/lib/stations-index";
import type { LineCode } from "@/lib/types";

export const dynamic = "force-dynamic";

interface ResolvedPlace {
  label: string;
  lat: number;
  lon: number;
}

export interface MatchedCorridorToll {
  corridorId: CorridorId;
  corridorName: string;
  direction: "EB" | "WB" | "NB" | "SB";
  entryLabel: string;
  exitLabel: string;
  price: number | null;
  status: CorridorStatus;
  note: string;
}

export interface CommutePayload {
  from: ResolvedPlace;
  to: ResolvedPlace;
  updatedAtET: string;
  routeCoords: [number, number][];
  distanceMiles: number;
  express: {
    totalToll: number | null;
    hasUnavailableSegment: boolean;
    etaMin: number;
    timeSavedMin: number;
    dollarsPerMinSaved: number | null;
    dollarsPerHourSaved: number | null;
    verdict: "Worth it" | "Borderline" | "Skip toll" | "Free right now" | "No toll lanes on route" | "Feed unavailable";
    segments: MatchedCorridorToll[];
  };
  freeLanes: {
    toll: 0;
    etaMin: number;
    delayMin: number;
    delayNote: string;
    delaySource: "vdot-incident-adjusted" | "estimated";
    nearbyIncidents: TrafficIncident[];
  };
  metro: {
    originStation: SlimStation;
    destStation: SlimStation;
    originAccessMiles: number;
    destWalkMiles: number;
    accessMode: "walk" | "drive";
    accessMin: number;
    accessCoords: [number, number][];
    egressMin: number;
    egressCoords: [number, number][];
    fare: number;
    fareSource: "wmata-live" | "wmata-schedule";
    parkingFee: number;
    totalCost: number;
    isPeak: boolean;
    etaMin: number;
    railMin: number;
    waitMin: number;
    metroPractical: boolean;
    driveParkingNote: string;
    nextTrain: {
      line: LineCode;
      destination: string;
      minutes: number | null;
      source: "wmata-live" | "unavailable";
    } | null;
  };
  widgetSummary: {
    winner: "free-drive" | "express" | "metro";
    winnerLabel: string;
    winnerReason: string;
    freeDriveMin: number;
    freeDriveMiles: number;
    expressDriveMin: number;
    expressDriveMiles: number;
    expressToll: number | null;
    metroTotalMin: number;
    metroCost: number;
    metroAccessMode: "walk" | "drive";
    metroAccessMin: number;
    metroAccessMiles: number;
    metroWalkDestMin: number;
    metroWalkDestMiles: number;
    metroPractical: boolean;
    nextTrainMin: number | null;
    originStation: string;
    destStation: string;
    updatedAtET: string;
  };
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 5500): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

async function resolvePlace(query: string, latParam?: string | null, lonParam?: string | null): Promise<ResolvedPlace | null> {
  if (latParam && lonParam) {
    const lat = Number(latParam);
    const lon = Number(lonParam);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      return { label: query || `${lat.toFixed(3)}, ${lon.toFixed(3)}`, lat, lon };
    }
  }
  const clean = query.trim().toLowerCase();
  if (!clean) return null;

  // Only match preset places on exact id/label/shortLabel so street addresses & POIs are always geocoded accurately
  const looksLikeStreet = /^\d+\s+/.test(clean);
  if (!looksLikeStreet) {
    const exact = PRESET_PLACES.find(
      (p) =>
        p.id === clean ||
        p.label.toLowerCase() === clean ||
        p.shortLabel.toLowerCase() === clean
    );
    if (exact) return { label: exact.label, lat: exact.lat, lon: exact.lon };
  }

  const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=1&viewbox=-77.90,39.32,-76.70,38.48&bounded=1&q=${encodeURIComponent(query)}`;
  const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&bbox=-77.90,38.48,-76.70,39.32&lat=38.88&lon=-77.22&limit=1`;

  const [nomRes, photonRes] = await Promise.allSettled([
    fetchWithTimeout(nomUrl, {
      headers: { "User-Agent": "MetroLiveDC/7.0 (https://metro-live.mondro.workers.dev)" },
    }, 4000).then((r) => (r.ok ? r.json() : null)),
    fetchWithTimeout(photonUrl, {
      headers: { Accept: "application/json", "User-Agent": "MetroLiveDC/7.0" },
    }, 3800).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (nomRes.status === "fulfilled" && Array.isArray(nomRes.value) && nomRes.value[0]?.lat && nomRes.value[0]?.lon) {
    const row = nomRes.value[0] as { display_name?: string; lat: string; lon: string };
    const shortName = (row.display_name || query).split(",").slice(0, 3).join(",").trim();
    return { label: shortName, lat: Number(row.lat), lon: Number(row.lon) };
  }
  if (photonRes.status === "fulfilled" && photonRes.value?.features?.[0]?.geometry?.coordinates) {
    const f = photonRes.value.features[0] as {
      geometry: { coordinates: [number, number] };
      properties?: { name?: string; housenumber?: string; street?: string; city?: string; state?: string };
    };
    const [lon, lat] = f.geometry.coordinates;
    const p = f.properties || {};
    const street = [p.housenumber, p.street].filter(Boolean).join(" ").trim();
    const label = [p.name || street || query, p.city, p.state].filter(Boolean).join(", ");
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      return { label, lat, lon };
    }
  }
  return null;
}

function minDistToPolyline(pt: [number, number], line: [number, number][]): { distM: number; idx: number } {
  let best = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < line.length; i++) {
    const d = haversine(pt, line[i]);
    if (d < best) {
      best = d;
      bestIdx = i;
    }
  }
  return { distM: best, idx: bestIdx };
}

function matchRouteToCorridor(route: [number, number][], corridor: [number, number][], thresholdM = 900) {
  const hits: Array<{ routeIdx: number; corrIdx: number; pt: [number, number] }> = [];
  for (let i = 0; i < route.length; i++) {
    const { distM, idx } = minDistToPolyline(route[i], corridor);
    if (distM <= thresholdM) {
      hits.push({ routeIdx: i, corrIdx: idx, pt: route[i] });
    }
  }
  if (hits.length < 3) return null;
  const first = hits[0];
  const last = hits[hits.length - 1];
  const spanM = haversine(first.pt, last.pt);
  if (spanM < 2200) return null;
  const forward = last.corrIdx > first.corrIdx;
  return {
    forward,
    entryPt: first.pt,
    exitPt: last.pt,
    spanMiles: spanM / 1609.344,
  };
}

function getEasternPeakState() {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
  const isWeekday = !["Sat", "Sun"].includes(parts.weekday);
  const mins = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  const isAmPeak = isWeekday && mins >= 6 * 60 && mins < 10 * 60;
  const isPmPeak = isWeekday && mins >= 15 * 60 && mins < 19 * 60 + 30;
  const isWmataPeak = isWeekday && ((mins >= 5 * 60 && mins < 9 * 60 + 30) || (mins >= 15 * 60 && mins < 19 * 60));
  return { isWeekday, isAmPeak, isPmPeak, isWmataPeak };
}

function nearestStations(lon: number, lat: number, count = 3): Array<{ station: SlimStation; distMiles: number }> {
  return WMATA_STATIONS.map((s) => ({
    station: s,
    distMiles: haversine([lon, lat], [s.lon, s.lat]) / 1609.344,
  }))
    .sort((a, b) => a.distMiles - b.distMiles)
    .slice(0, count);
}

function pickBestStationPair(fromLon: number, fromLat: number, toLon: number, toLat: number) {
  const origCands = nearestStations(fromLon, fromLat, 3);
  const destCands = nearestStations(toLon, toLat, 2);
  let best = { orig: origCands[0], dest: destCands[0], score: Infinity };
  for (const o of origCands) {
    for (const d of destCands) {
      if (o.station.code === d.station.code) continue;
      const sharedLine = o.station.lineCodes.some((l) => d.station.lineCodes.includes(l));
      const accessPen = o.distMiles <= 0.75 ? o.distMiles * 18 : o.distMiles * 3.8 + 4;
      const egressPen = d.distMiles * 18;
      const transferPen = sharedLine ? 0 : 6;
      const railMiles = haversine([o.station.lon, o.station.lat], [d.station.lon, d.station.lat]) / 1609.344;
      const score = accessPen + egressPen + transferPen + railMiles * 2.1;
      if (score < best.score) {
        best = { orig: o, dest: d, score };
      }
    }
  }
  return { origSt: best.orig, destSt: best.dest };
}

async function fetchOsrmLeg(
  profile: "driving" | "foot",
  fromLon: number,
  fromLat: number,
  toLon: number,
  toLat: number,
  fallbackMiles: number
): Promise<{ miles: number; minutes: number; coords: [number, number][] }> {
  const fallbackCoords: [number, number][] = [
    [fromLon, fromLat],
    [toLon, toLat],
  ];
  const fallbackMin =
    profile === "foot"
      ? Math.max(2, Math.round(fallbackMiles * 19.5))
      : Math.max(3, Math.round(fallbackMiles * 2.8 + 2));

  try {
    const osrmUrl = `https://router.project-osrm.org/route/v1/${profile}/${fromLon},${fromLat};${toLon},${toLat}?geometries=geojson&overview=simplified`;
    const res = await fetchWithTimeout(osrmUrl, { headers: { "User-Agent": "MetroLiveDC/6.0" } }, 3800);
    if (res.ok) {
      const json = (await res.json()) as {
        routes?: Array<{ distance: number; duration: number; geometry?: { coordinates?: [number, number][] } }>;
      };
      const rt = json.routes?.[0];
      if (rt && Number.isFinite(rt.distance) && Number.isFinite(rt.duration)) {
        const miles = rt.distance / 1609.344;
        // OSRM foot server sometimes uses driving speeds on public demo; clamp walking speed ~3 mph (20 min/mi)
        const rawMin = Math.round(rt.duration / 60);
        const minutes =
          profile === "foot"
            ? Math.max(2, Math.round(Math.max(rawMin, miles * 18.5)))
            : Math.max(3, rawMin);
        return {
          miles: Number(miles.toFixed(2)),
          minutes,
          coords: rt.geometry?.coordinates?.length ? rt.geometry.coordinates : fallbackCoords,
        };
      }
    }
  } catch {
    // fallback below
  }
  return {
    miles: Number((fallbackMiles * 1.18).toFixed(2)),
    minutes: fallbackMin,
    coords: fallbackCoords,
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("from") || "Fairfax, VA";
  const toQuery = url.searchParams.get("to") || "Downtown DC";

  const fromLatParam = url.searchParams.get("fromLat") ?? url.searchParams.get("originLat");
  const fromLonParam = url.searchParams.get("fromLon") ?? url.searchParams.get("originLng") ?? url.searchParams.get("originLon");
  const toLatParam = url.searchParams.get("toLat") ?? url.searchParams.get("destLat");
  const toLonParam = url.searchParams.get("toLon") ?? url.searchParams.get("destLng") ?? url.searchParams.get("destLon");

  const [fromPlace, toPlace, tolls, traffic] = await Promise.all([
    resolvePlace(fromQuery, fromLatParam, fromLonParam),
    resolvePlace(toQuery, toLatParam, toLonParam),
    getLiveTolls(true),
    getLiveTraffic().catch(() => null),
  ]);

  if (!fromPlace || !toPlace) {
    return NextResponse.json(
      { error: !fromPlace ? `Could not find origin "${fromQuery}"` : `Could not find destination "${toQuery}"` },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  let routeCoords: [number, number][] = [
    [fromPlace.lon, fromPlace.lat],
    [toPlace.lon, toPlace.lat],
  ];
  let distanceMiles = (haversine([fromPlace.lon, fromPlace.lat], [toPlace.lon, toPlace.lat]) / 1609.344) * 1.25;
  let baselineDurationMin = Math.max(8, Math.round(distanceMiles * 1.45));

  try {
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromPlace.lon},${fromPlace.lat};${toPlace.lon},${toPlace.lat}?geometries=geojson&overview=simplified`;
    const r = await fetchWithTimeout(osrmUrl, { headers: { "User-Agent": "MetroLiveDC/1.0" } }, 6000);
    if (r.ok) {
      const json = (await r.json()) as {
        routes?: Array<{ distance: number; duration: number; geometry?: { coordinates?: [number, number][] } }>;
      };
      const rt = json.routes?.[0];
      if (rt?.geometry?.coordinates?.length) {
        routeCoords = rt.geometry.coordinates;
        distanceMiles = rt.distance / 1609.344;
        baselineDurationMin = Math.max(5, Math.round(rt.duration / 60));
      }
    }
  } catch {
    // keep haversine fallback
  }

  const matchedSegments: MatchedCorridorToll[] = [];
  const raw = tolls.raw!;

  // 2a. I-66 Outside
  const m66Out = matchRouteToCorridor(routeCoords, CORRIDOR_GEOMETRY["i66-outside"], 400);
  if (m66Out) {
    const dir: "EB" | "WB" = m66Out.forward ? "EB" : "WB";
    const dirChar = dir === "EB" ? "E" : "W";
    const gantries = GANTRIES_66_OUT.filter((g) => g.dir === dirChar);
    let entryG = gantries[0];
    let bestD = Infinity;
    for (const g of gantries) {
      const d = haversine(m66Out.entryPt, [g.lon, g.lat]);
      if (d < bestD) {
        bestD = d;
        entryG = g;
      }
    }
    const liveRate = raw.i66OutByGantry[entryG.id]?.rate ?? null;
    matchedSegments.push({
      corridorId: "i66-outside",
      corridorName: "I-66 Outside",
      direction: dir,
      entryLabel: entryG.shortLabel,
      exitLabel: dir === "EB" ? "I-495" : "Westbound Exit",
      price: liveRate,
      status: liveRate !== null ? "tolling" : "unavailable",
      note: liveRate !== null ? `Live 66 Express gantry #${entryG.id}` : "66 Express feed unavailable",
    });
  }

  // 2b. I-66 Inside
  const m66In = matchRouteToCorridor(routeCoords, CORRIDOR_GEOMETRY["i66-inside"], 350);
  if (m66In) {
    const dir: "EB" | "WB" = m66In.forward ? "EB" : "WB";
    const isActive = raw.i66InActiveDir === dir;
    if (!isActive) {
      matchedSegments.push({
        corridorId: "i66-inside",
        corridorName: "I-66 Inside",
        direction: dir,
        entryLabel: dir === "EB" ? "I-495" : "DC / Rosslyn",
        exitLabel: dir === "EB" ? "DC / Rosslyn" : "I-495",
        price: 0,
        status: "free-off-peak",
        note: "Free (off-peak)",
      });
    } else {
      let key = dir === "EB" ? "EB-1-16" : "WB-16-4";
      let exitLbl = dir === "EB" ? "DC / TR Bridge" : "Rt 7 / I-495";
      if (dir === "EB") {
        const exitLon = m66In.exitPt[0];
        if (exitLon < -77.17) {
          key = "EB-1-4";
          exitLbl = "Route 7";
        } else if (exitLon < -77.10) {
          key = "EB-1-12";
          exitLbl = "Ballston";
        } else if (exitLon < -77.065) {
          key = "EB-1-14";
          exitLbl = "Rosslyn";
        }
      } else {
        const exitLon = m66In.exitPt[0];
        if (exitLon > -77.14) {
          key = "WB-16-12";
          exitLbl = "Ballston";
        } else if (exitLon > -77.18) {
          key = "WB-16-11";
          exitLbl = "Wash Blvd";
        }
      }
      const price = raw.i66InRates[key] ?? null;
      matchedSegments.push({
        corridorId: "i66-inside",
        corridorName: "I-66 Inside",
        direction: dir,
        entryLabel: dir === "EB" ? "I-495" : "Washington DC",
        exitLabel: exitLbl,
        price,
        status: price !== null ? "tolling" : "unavailable",
        note: price !== null ? "Live VDOT peak dynamic toll" : "VDOT feed unavailable",
      });
    }
  }

  // 2c. I-495 Express
  const m495 = matchRouteToCorridor(routeCoords, CORRIDOR_GEOMETRY.i495, 380);
  if (m495) {
    const dir: "NB" | "SB" = m495.forward ? "NB" : "SB";
    const dirChar = dir === "NB" ? "N" : "S";
    const pairs = OD_495_PAIRS.filter((p) => p.dir === dirChar);
    let bestPair = pairs[0];
    let bestScore = Infinity;
    for (const p of pairs) {
      const score =
        haversine(m495.entryPt, [p.entryLng, p.entryLat]) + haversine(m495.exitPt, [p.exitLng, p.exitLat]);
      if (score < bestScore) {
        bestScore = score;
        bestPair = p;
      }
    }
    const od = bestPair?.ods?.[0];
    const hit = od ? raw.i495ByOd[od] : undefined;
    matchedSegments.push({
      corridorId: "i495",
      corridorName: "I-495 Express",
      direction: dir,
      entryLabel: bestPair.entryLabel
        .replace("Interstate 66", "I-66")
        .replace("Route 7 (Leesburg Pike)", "Rt 7 / Tysons")
        .replace("495 Express Lanes Start/", "")
        .replace("495 Express Lanes End/", ""),
      exitLabel: bestPair.exitLabel
        .replace("Interstate 66", "I-66")
        .replace("Route 7 (Leesburg Pike)", "Rt 7 / Tysons")
        .replace("495 Express Lanes Start/", "")
        .replace("495 Express Lanes End/", ""),
      price: hit ? hit.price : null,
      status: hit ? (hit.status === "closed" ? "closed" : "tolling") : "unavailable",
      note: hit ? `Live Transurban ${od}` : "Transurban feed unavailable",
    });
  }

  // 2d. I-395 Express Lanes (Reversible)
  const m395 = matchRouteToCorridor(routeCoords, CORRIDOR_GEOMETRY.i395, 420);
  if (m395) {
    const dir: "NB" | "SB" = m395.forward ? "NB" : "SB";
    const dirChar = dir === "NB" ? "N" : "S";
    const pairs = OD_395_PAIRS.filter((p) => p.dir === dirChar);
    let bestPair = pairs[0];
    let bestScore = Infinity;
    for (const p of pairs) {
      const score =
        haversine(m395.entryPt, [p.entryLng, p.entryLat]) + haversine(m395.exitPt, [p.exitLng, p.exitLat]);
      if (score < bestScore) {
        bestScore = score;
        bestPair = p;
      }
    }
    const od = bestPair?.ods?.[0];
    const hit = od ? raw.i495ByOd[od] : undefined;
    const isClosed = hit?.status === "closed" || (raw.reversibleDir !== dir && raw.reversibleDir !== "REVERSING");
    const revNote =
      raw.reversibleDir === "NB"
        ? "Closed · Currently NB Open → DC"
        : raw.reversibleDir === "SB"
        ? "Closed · Currently SB Open"
        : "Reversing direction";
    if (bestPair) {
      matchedSegments.push({
        corridorId: "i395",
        corridorName: "I-395 Express",
        direction: dir,
        entryLabel: bestPair.entryLabel.replace("I-395 Near ", "").replace("Near Pentagon/", "Pentagon / "),
        exitLabel: bestPair.exitLabel.replace("I-395 Near ", "").replace("Near Pentagon/", "Pentagon / "),
        price: isClosed ? null : hit ? hit.price : null,
        status: isClosed ? "closed" : hit ? "tolling" : "unavailable",
        note: isClosed ? revNote : hit ? `Live Transurban ${od}` : "Transurban feed unavailable",
      });
    }
  }

  // 2e. I-95 Express Lanes (Reversible)
  const m95 = matchRouteToCorridor(routeCoords, CORRIDOR_GEOMETRY.i95, 450);
  if (m95) {
    // CORRIDOR_GEOMETRY.i95 runs North->South (Springfield -> Stafford)
    const dir: "NB" | "SB" = m95.forward ? "SB" : "NB";
    const dirChar = dir === "NB" ? "N" : "S";
    const pairs = OD_95_PAIRS.filter((p) => p.dir === dirChar);
    let bestPair = pairs[0];
    let bestScore = Infinity;
    for (const p of pairs) {
      const score =
        haversine(m95.entryPt, [p.entryLng, p.entryLat]) + haversine(m95.exitPt, [p.exitLng, p.exitLat]);
      if (score < bestScore) {
        bestScore = score;
        bestPair = p;
      }
    }
    const od = bestPair?.ods?.[0];
    const hit = od ? raw.i495ByOd[od] : undefined;
    const isClosed = hit?.status === "closed" || (raw.reversibleDir !== dir && raw.reversibleDir !== "REVERSING");
    const revNote =
      raw.reversibleDir === "NB"
        ? "Closed · Currently NB Open → DC"
        : raw.reversibleDir === "SB"
        ? "Closed · Currently SB Open"
        : "Reversing direction";
    if (bestPair) {
      matchedSegments.push({
        corridorId: "i95",
        corridorName: "I-95 Express",
        direction: dir,
        entryLabel: bestPair.entryLabel.replace("I-395 Near ", "").replace("I-495 EB / ", ""),
        exitLabel: bestPair.exitLabel.replace("I-395 Near ", "").replace("I-495 EB / ", ""),
        price: isClosed ? null : hit ? hit.price : null,
        status: isClosed ? "closed" : hit ? "tolling" : "unavailable",
        note: isClosed ? revNote : hit ? `Live Transurban ${od}` : "Transurban feed unavailable",
      });
    }
  }

  // Match live VDOT 511 incidents along the driving route (within 1.5 km)
  const nearbyIncidents: TrafficIncident[] = [];
  if (traffic?.incidents?.length) {
    const step = Math.max(1, Math.floor(routeCoords.length / 80));
    for (const inc of traffic.incidents) {
      let minD = Infinity;
      for (let i = 0; i < routeCoords.length; i += step) {
        const d = haversine([inc.lon, inc.lat], routeCoords[i]);
        if (d < minD) minD = d;
        if (minD <= 1500) break;
      }
      if (minD <= 1500) nearbyIncidents.push(inc);
    }
  }

  const peak = getEasternPeakState();
  const openSegments = matchedSegments.filter((s) => s.status !== "closed");
  const hasUnavailableSegment = openSegments.some((s) => s.price === null);
  const totalToll =
    openSegments.length === 0
      ? 0
      : hasUnavailableSegment
      ? null
      : Number(openSegments.reduce((acc, s) => acc + (s.price ?? 0), 0).toFixed(2));

  const tollCorridorMiles =
    (m66Out?.spanMiles ?? 0) +
    (m66In?.spanMiles ?? 0) +
    (m495?.spanMiles ?? 0) +
    (m395 && raw.reversibleDir === (m395.forward ? "NB" : "SB") ? m395.spanMiles : 0) +
    (m95 && raw.reversibleDir === (m95.forward ? "SB" : "NB") ? m95.spanMiles : 0);
  const heatFactor =
    totalToll !== null && totalToll > 0
      ? Math.min(1.6, 0.45 + totalToll / 16)
      : peak.isAmPeak || peak.isPmPeak
      ? 0.75
      : 0.25;
  const incidentDelayMin = Math.min(
    18,
    nearbyIncidents.reduce(
      (sum, inc) => sum + (inc.severity === "major" ? 7 : inc.severity === "minor" ? 3 : 2),
      0
    )
  );
  const baseDelayMin =
    openSegments.length === 0
      ? 0
      : Math.max(2, Math.round(tollCorridorMiles * 0.95 * heatFactor));
  const delayMin = baseDelayMin + incidentDelayMin;
  const delaySource: "vdot-incident-adjusted" | "estimated" =
    nearbyIncidents.length > 0 ? "vdot-incident-adjusted" : "estimated";
  const expressEtaMin = baselineDurationMin;
  const freeEtaMin = baselineDurationMin + delayMin;
  const timeSavedMin = Math.max(0, freeEtaMin - expressEtaMin);

  const dollarsPerMinSaved =
    totalToll !== null && totalToll > 0 && timeSavedMin > 0
      ? Number((totalToll / timeSavedMin).toFixed(2))
      : null;
  const dollarsPerHourSaved =
    dollarsPerMinSaved !== null ? Math.round(dollarsPerMinSaved * 60) : null;

  let verdict: CommutePayload["express"]["verdict"] = "No toll lanes on route";
  if (matchedSegments.length > 0) {
    if (totalToll === null) verdict = "Feed unavailable";
    else if (totalToll === 0) verdict = "Free right now";
    else if (dollarsPerMinSaved !== null && dollarsPerMinSaved <= 0.75) verdict = "Worth it";
    else if (dollarsPerMinSaved !== null && dollarsPerMinSaved <= 1.45) verdict = "Borderline";
    else verdict = "Skip toll";
  }

  const { origSt, destSt } = pickBestStationPair(fromPlace.lon, fromPlace.lat, toPlace.lon, toPlace.lat);
  const accessMode: "walk" | "drive" = origSt.distMiles <= 0.75 ? "walk" : "drive";
  const [accessLeg, egressLeg] = await Promise.all([
    fetchOsrmLeg(
      accessMode === "walk" ? "foot" : "driving",
      fromPlace.lon,
      fromPlace.lat,
      origSt.station.lon,
      origSt.station.lat,
      origSt.distMiles
    ),
    fetchOsrmLeg(
      "foot",
      destSt.station.lon,
      destSt.station.lat,
      toPlace.lon,
      toPlace.lat,
      destSt.distMiles
    ),
  ]);
  const railDistMiles =
    haversine([origSt.station.lon, origSt.station.lat], [destSt.station.lon, destSt.station.lat]) / 1609.344;
  let fare = peak.isWmataPeak
    ? Number(Math.min(6.75, Math.max(2.25, 2.25 + Math.max(0, railDistMiles - 3) * 0.38)).toFixed(2))
    : 2.25;
  let fareSource: "wmata-live" | "wmata-schedule" = "wmata-schedule";
  let railMin = Math.max(6, Math.round(railDistMiles * 2.15 + 4));
  let nextTrain: CommutePayload["metro"]["nextTrain"] = null;

  const wmataKey = process.env.WMATA_API_KEY;
  if (wmataKey && origSt.station.code !== destSt.station.code) {
    const [fareRes, predRes] = await Promise.all([
      fetchWithTimeout(
        `https://api.wmata.com/Rail.svc/json/jSrcStationToDstStationInfo?FromStationCode=${origSt.station.code}&ToStationCode=${destSt.station.code}`,
        { headers: { api_key: wmataKey } },
        4500
      ).catch(() => null),
      fetchWithTimeout(
        `https://api.wmata.com/StationPrediction.svc/json/GetPrediction/${origSt.station.code}`,
        { headers: { api_key: wmataKey } },
        4500
      ).catch(() => null),
    ]);

    if (fareRes?.ok) {
      try {
        const fj = (await fareRes.json()) as {
          StationToStationInfos?: Array<{
            RailTime?: number;
            RailFare?: { PeakTime?: number; OffPeakTime?: number };
          }>;
        };
        const info = fj.StationToStationInfos?.[0];
        if (info?.RailFare) {
          const liveFare = peak.isWmataPeak ? info.RailFare.PeakTime : info.RailFare.OffPeakTime;
          if (typeof liveFare === "number" && liveFare > 0) {
            fare = Number(liveFare.toFixed(2));
            fareSource = "wmata-live";
          }
          if (typeof info.RailTime === "number" && info.RailTime > 0) {
            railMin = info.RailTime;
          }
        }
      } catch {
        // keep fallback
      }
    }

    if (predRes?.ok) {
      try {
        const pj = (await predRes.json()) as {
          Trains?: Array<{ Line?: string; DestinationName?: string; Min?: string }>;
        };
        const first = (pj.Trains || []).find(
          (t) => t.Line && ["RD", "OR", "SV", "BL", "YL", "GR"].includes(t.Line) && t.DestinationName
        );
        if (first && first.Line) {
          const mins =
            first.Min === "ARR" || first.Min === "BRD"
              ? 0
              : Number.isFinite(Number(first.Min))
              ? Number(first.Min)
              : null;
          nextTrain = {
            line: first.Line as LineCode,
            destination: first.DestinationName!,
            minutes: mins,
            source: "wmata-live",
          };
        }
      } catch {
        // ignore
      }
    }
  }

  const accessMin = accessLeg.minutes;
  const egressMin = egressLeg.minutes;
  // Use the exact live "next train" minutes so the breakdown, badge and total all agree
  const waitMin =
    nextTrain?.minutes !== null && nextTrain?.minutes !== undefined ? nextTrain.minutes : 6;
  const metroTotalMin = accessMin + waitMin + railMin + egressMin;

  // WMATA commuter station parking fee (free on weekends, $4.95 weekday at suburban garages when driving to station)
  const PARKING_STATIONS = new Set([
    "K08", "K07", "K06", "K05", "N06", "N08", "N09", "N11", "N12",
    "J03", "J02", "C15", "A15", "D13", "G05", "E10", "F11", "B11",
  ]);
  const etNow = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const isWeekend = etNow.getDay() === 0 || etNow.getDay() === 6;
  const needsStationParking = PARKING_STATIONS.has(origSt.station.code) && origSt.distMiles >= 0.6;
  const parkingFee = needsStationParking ? (isWeekend ? 0 : 4.95) : 0;
  const totalCost = Number((fare + parkingFee).toFixed(2));
  const isDcCoreDest =
    toPlace.lat >= 38.88 && toPlace.lat <= 38.92 && toPlace.lon >= -77.06 && toPlace.lon <= -77.00;
  const driveParkingNote = isDcCoreDest
    ? "DC garage ~$18–25/day"
    : toPlace.label.toLowerCase().includes("rosslyn") || toPlace.label.toLowerCase().includes("ballston")
    ? "Arlington garage ~$12–18/day"
    : "Destination parking varies";

  // Smart suburban / driving-only detection: hide Metro from verdict when destination is far from rail
  const sameStation = origSt.station.code === destSt.station.code;
  const metroPractical =
    !sameStation &&
    egressLeg.miles <= 2.0 &&
    !(egressLeg.miles > 1.2 && metroTotalMin > freeEtaMin * 2);

  // Compute 3-way door-to-door winner (Free Drive vs Express Lanes vs Door-to-Door Metro)
  let winner: "free-drive" | "express" | "metro" = "free-drive";
  let winnerLabel = "Free Drive";
  let winnerReason = `${freeEtaMin} min door-to-door · $0 toll`;
  const hasActiveToll = totalToll !== null && totalToll > 0 && timeSavedMin >= 4;
  if (
    metroPractical &&
    metroTotalMin <= freeEtaMin + 5 &&
    (hasActiveToll ? totalCost < (totalToll ?? 0) + 4 : true)
  ) {
    winner = "metro";
    winnerLabel = "Door-to-Door Metro";
    winnerReason = `${metroTotalMin} min total · $${totalCost.toFixed(2)} (${origSt.station.name} → ${destSt.station.name})`;
  } else if (hasActiveToll && (verdict === "Worth it" || (timeSavedMin >= 8 && (totalToll ?? 99) <= 14))) {
    winner = "express";
    winnerLabel = "Express Lanes";
    winnerReason = `${expressEtaMin} min (saves ${timeSavedMin}m) · $${(totalToll ?? 0).toFixed(2)} live toll`;
  } else {
    winner = "free-drive";
    winnerLabel = "Free Drive";
    winnerReason =
      totalToll && totalToll > 0
        ? `${freeEtaMin} min · skip $${totalToll.toFixed(2)} toll (only saves ${timeSavedMin}m)`
        : `${freeEtaMin} min door-to-door · $0 toll`;
  }

  const distRounded = Number(distanceMiles.toFixed(1));
  const accessMilesRounded = Number(accessLeg.miles.toFixed(1));
  const egressMilesRounded = Number(egressLeg.miles.toFixed(1));

  const payload: CommutePayload = {
    from: fromPlace,
    to: toPlace,
    updatedAtET: tolls.etClock,
    routeCoords,
    distanceMiles: distRounded,
    express: {
      totalToll,
      hasUnavailableSegment,
      etaMin: expressEtaMin,
      timeSavedMin,
      dollarsPerMinSaved,
      dollarsPerHourSaved,
      verdict,
      segments: matchedSegments,
    },
    freeLanes: {
      toll: 0,
      etaMin: freeEtaMin,
      delayMin,
      delayNote:
        nearbyIncidents.length > 0
          ? `+${delayMin}m (live VDOT ${nearbyIncidents.length} incident${nearbyIncidents.length > 1 ? "s" : ""})`
          : delayMin > 0
          ? `+${delayMin}m est. traffic delay`
          : "Normal flow",
      delaySource,
      nearbyIncidents,
    },
    metro: {
      originStation: origSt.station,
      destStation: destSt.station,
      originAccessMiles: accessMilesRounded,
      destWalkMiles: egressMilesRounded,
      accessMode,
      accessMin,
      accessCoords: accessLeg.coords,
      egressMin,
      egressCoords: egressLeg.coords,
      fare,
      fareSource,
      parkingFee,
      totalCost,
      isPeak: peak.isWmataPeak,
      etaMin: metroTotalMin,
      railMin,
      waitMin,
      metroPractical,
      driveParkingNote,
      nextTrain,
    },
    widgetSummary: {
      winner,
      winnerLabel,
      winnerReason,
      freeDriveMin: freeEtaMin,
      freeDriveMiles: distRounded,
      expressDriveMin: expressEtaMin,
      expressDriveMiles: distRounded,
      expressToll: totalToll,
      metroTotalMin,
      metroCost: totalCost,
      metroAccessMode: accessMode,
      metroAccessMin: accessMin,
      metroAccessMiles: accessMilesRounded,
      metroWalkDestMin: egressMin,
      metroWalkDestMiles: egressMilesRounded,
      metroPractical,
      nextTrainMin: nextTrain?.minutes ?? null,
      originStation: origSt.station.name,
      destStation: destSt.station.name,
      updatedAtET: tolls.etClock,
    },
  };

  return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
}
