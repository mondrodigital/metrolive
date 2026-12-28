import { NextResponse } from "next/server";
import { haversine } from "@/lib/geo";
import { compareDrives, type DriveWay, type MatchedCorridorToll } from "@/lib/drive-options";
import { PRESET_PLACES } from "@/lib/toll-corridors";
import { outageNote } from "@/lib/toll-format";
import { getLiveTolls } from "@/lib/tolls-service";
import { getLiveTraffic, type TrafficIncident } from "@/lib/traffic-service";
import { WMATA_STATIONS, type SlimStation } from "@/lib/stations-index";
import type { LineCode } from "@/lib/types";

export const dynamic = "force-dynamic";

interface ResolvedPlace {
  label: string;
  lat: number;
  lon: number;
}

export interface CommutePayload {
  from: ResolvedPlace;
  to: ResolvedPlace;
  updatedAtET: string;
  /** Every way to drive it, best first. */
  ways: DriveWay[];
  express: {
    /** The matching entry in `ways`. */
    wayId: string | null;
    totalToll: number | null;
    hasUnavailableSegment: boolean;
    etaMin: number;
    timeSavedMin: number;
    dollarsPerMinSaved: number | null;
    dollarsPerHourSaved: number | null;
    verdict: "Worth it" | "Borderline" | "Skip toll" | "Free right now" | "No toll lanes on route" | "Feed unavailable";
    segments: MatchedCorridorToll[];
    /** Why there is no Express option, when the reason is worth knowing. */
    note: string | null;
    /** Set when a road on this trip has no price because its operator isn't sending any. */
    priceNote: string | null;
  };
  freeLanes: {
    /** The matching entry in `ways`. */
    wayId: string;
    toll: number;
    /** The toll road on the path when there is no way to drive for free. */
    tollRoad: string | null;
    etaMin: number;
    delayMin: number;
    delayNote: string;
    delaySource: "live-traffic" | "vdot-incident-adjusted" | "estimated";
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

  const peak = getEasternPeakState();
  const drive = await compareDrives(
    [fromPlace.lon, fromPlace.lat],
    [toPlace.lon, toPlace.lat],
    tolls.raw!,
    traffic?.incidents ?? [],
    peak.isAmPeak || peak.isPmPeak,
    url.searchParams.get("brief") === "1"
  );
  const { express: exp, free } = drive;
  const totalToll = exp ? exp.toll : 0;
  const hasUnavailableSegment = exp !== null && exp.toll === null;
  const expressEtaMin = exp ? exp.etaMin : free.etaMin;
  const freeEtaMin = free.etaMin;
  const timeSavedMin = Math.max(0, freeEtaMin - expressEtaMin);
  const delayMin = free.delayMin;
  const nearbyIncidents = free.incidents;
  const delaySource = free.live ? "live-traffic" : nearbyIncidents.length > 0 ? "vdot-incident-adjusted" : "estimated";

  const dollarsPerMinSaved =
    totalToll !== null && totalToll > 0 && timeSavedMin > 0
      ? Number((totalToll / timeSavedMin).toFixed(2))
      : null;
  const dollarsPerHourSaved =
    dollarsPerMinSaved !== null ? Math.round(dollarsPerMinSaved * 60) : null;

  let verdict: CommutePayload["express"]["verdict"] = "No toll lanes on route";
  if (exp) {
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
  // Only a train that is still to come once you reach the platform counts. Otherwise use a usual wait
  const AVERAGE_WAIT = 6;
  const nextIn = nextTrain?.minutes;
  const waitMin =
    nextIn !== null && nextIn !== undefined && nextIn >= accessMin
      ? Math.min(nextIn - accessMin, 20)
      : AVERAGE_WAIT;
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

  const freeMiles = free.miles;
  const expressMiles = (exp ?? free).miles;
  const accessMilesRounded = Number(accessLeg.miles.toFixed(1));
  const egressMilesRounded = Number(egressLeg.miles.toFixed(1));

  const payload: CommutePayload = {
    from: fromPlace,
    to: toPlace,
    updatedAtET: tolls.etClock,
    ways: drive.ways,
    express: {
      wayId: exp?.id ?? null,
      totalToll,
      hasUnavailableSegment,
      etaMin: expressEtaMin,
      timeSavedMin,
      dollarsPerMinSaved,
      dollarsPerHourSaved,
      verdict,
      segments: exp?.segments ?? [],
      note: drive.expressNote,
      priceNote: outageNote(
        tolls.corridors.filter((k) =>
          drive.ways.some((w) => w.segments.some((x) => x.corridorId === k.id && x.status === "unavailable"))
        )
      ),
    },
    freeLanes: {
      wayId: free.id,
      toll: free.toll ?? 0,
      tollRoad: free.tollRoad ?? (free.toll === 0 ? null : "I-66"),
      etaMin: freeEtaMin,
      delayMin,
      delayNote:
        free.live
          ? `+${delayMin}m in live traffic`
          : nearbyIncidents.length > 0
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
      freeDriveMiles: freeMiles,
      expressDriveMin: expressEtaMin,
      expressDriveMiles: expressMiles,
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
