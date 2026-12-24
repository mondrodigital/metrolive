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
    fare: number;
    fareSource: "wmata-live" | "wmata-schedule";
    parkingFee: number;
    totalCost: number;
    isPeak: boolean;
    etaMin: number;
    railMin: number;
    waitMin: number;
    driveParkingNote: string;
    nextTrain: {
      line: LineCode;
      destination: string;
      minutes: number | null;
      source: "wmata-live" | "unavailable";
    } | null;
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

  const exact = PRESET_PLACES.find(
    (p) =>
      p.id === clean ||
      p.label.toLowerCase() === clean ||
      p.shortLabel.toLowerCase() === clean ||
      p.label.toLowerCase().includes(clean) ||
      clean.includes(p.shortLabel.toLowerCase())
  );
  if (exact) return { label: exact.label, lat: exact.lat, lon: exact.lon };

  try {
    const q = clean.includes("va") || clean.includes("dc") || clean.includes("md") ? query : `${query}, Northern Virginia`;
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&viewbox=-77.78,39.18,-76.82,38.62&bounded=1&q=${encodeURIComponent(q)}`;
    const res = await fetchWithTimeout(url, {
      headers: { "User-Agent": "MetroLiveDC/1.0 (https://metro-live.mondro.workers.dev)" },
    });
    if (res.ok) {
      const rows = (await res.json()) as Array<{ display_name?: string; lat?: string; lon?: string }>;
      if (rows?.[0]?.lat && rows?.[0]?.lon) {
        const shortName = (rows[0].display_name || query).split(",").slice(0, 2).join(",").trim();
        return { label: shortName, lat: Number(rows[0].lat), lon: Number(rows[0].lon) };
      }
    }
  } catch {
    // fallback below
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

function nearestStation(lon: number, lat: number): { station: SlimStation; distMiles: number } {
  let best = WMATA_STATIONS[0];
  let bestM = Infinity;
  for (const s of WMATA_STATIONS) {
    const d = haversine([lon, lat], [s.lon, s.lat]);
    if (d < bestM) {
      bestM = d;
      best = s;
    }
  }
  return { station: best, distMiles: bestM / 1609.344 };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("from") || "Fairfax, VA";
  const toQuery = url.searchParams.get("to") || "Downtown DC";

  const [fromPlace, toPlace, tolls, traffic] = await Promise.all([
    resolvePlace(fromQuery, url.searchParams.get("fromLat"), url.searchParams.get("fromLon")),
    resolvePlace(toQuery, url.searchParams.get("toLat"), url.searchParams.get("toLon")),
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

  const origSt = nearestStation(fromPlace.lon, fromPlace.lat);
  const destSt = nearestStation(toPlace.lon, toPlace.lat);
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

  const accessMin = Math.min(18, Math.max(4, Math.round(origSt.distMiles * 3.2)));
  const egressMin = Math.min(15, Math.max(3, Math.round(destSt.distMiles * 12)));
  const waitMin =
    nextTrain?.minutes !== null && nextTrain?.minutes !== undefined ? Math.min(12, nextTrain.minutes) : 6;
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

  const payload: CommutePayload = {
    from: fromPlace,
    to: toPlace,
    updatedAtET: tolls.etClock,
    routeCoords,
    distanceMiles: Number(distanceMiles.toFixed(1)),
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
      originAccessMiles: Number(origSt.distMiles.toFixed(1)),
      destWalkMiles: Number(destSt.distMiles.toFixed(1)),
      fare,
      fareSource,
      parkingFee,
      totalCost,
      isPeak: peak.isWmataPeak,
      etaMin: metroTotalMin,
      railMin,
      waitMin,
      driveParkingNote,
      nextTrain,
    },
  };

  return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
}
