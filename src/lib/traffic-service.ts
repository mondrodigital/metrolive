// Live VDOT 511 Incidents, Work Zones, and Highway CCTV Cameras for Northern Virginia

export type IncidentSeverity = "major" | "minor" | "workzone";
export type CorridorKey = "I-66" | "I-495" | "I-95" | "I-395" | "Dulles/267" | "NoVA";

export interface TrafficIncident {
  id: string;
  severity: IncidentSeverity;
  type: string;
  route: string;
  corridor: CorridorKey;
  location: string;
  description: string;
  shortImpact: string;
  impactScore: number;
  isHighImpact: boolean;
  lat: number;
  lon: number;
  mileMarker?: string;
}

export interface CorridorIncidentStatus {
  corridor: CorridorKey;
  highCount: number;
  minorCount: number;
  status: "clear" | "minor" | "major";
}

export interface IncidentSummary {
  headline: string;
  highImpactCount: number;
  minorCount: number;
  corridors: CorridorIncidentStatus[];
  topIncidents: TrafficIncident[];
  minorIncidents: TrafficIncident[];
}

export interface TrafficCamera {
  id: string;
  name: string;
  route: string;
  corridor: CorridorKey;
  description: string;
  jurisdiction: string;
  lat: number;
  lon: number;
  imageUrl: string;
  streamUrl?: string;
  iosStreamUrl?: string;
  mileMarker?: number;
}

export interface TrafficPayload {
  updatedAt: string;
  incidents: TrafficIncident[];
  cameras: TrafficCamera[];
  summary: IncidentSummary;
  counts: {
    incidents: number;
    major: number;
    minor: number;
    workzones: number;
    highImpact: number;
    cameras: number;
  };
  source: string;
}

// Northern Virginia bounding box covering I-66 (Gainesville->DC), I-495, I-395, I-95 (Stafford->DC), Dulles/267
const NOVA_BBOX = {
  minLat: 38.45,
  maxLat: 39.04,
  minLon: -77.68,
  maxLon: -76.96,
};

function inNova(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= NOVA_BBOX.minLat &&
    lat <= NOVA_BBOX.maxLat &&
    lon >= NOVA_BBOX.minLon &&
    lon <= NOVA_BBOX.maxLon
  );
}

function classifyCorridor(routeRaw: string, descRaw = ""): CorridorKey {
  const s = `${routeRaw} ${descRaw}`.toUpperCase();
  if (/\bI-?395\b/.test(s)) return "I-395";
  if (/\bI-?495\b/.test(s) || /CAPITAL BELTWAY/.test(s)) return "I-495";
  if (/\bI-?66\b/.test(s)) return "I-66";
  if (/\bI-?95\b/.test(s)) return "I-95";
  if (/\b(VA-?|RT\.?\s*)?267\b/.test(s) || /DULLES TOLL/.test(s) || /DULLES ACCESS/.test(s)) return "Dulles/267";
  return "NoVA";
}

function buildShortImpact(type: string, desc: string, severity: IncidentSeverity): string {
  const d = desc.toLowerCase();
  const parts: string[] = [];

  if (/all\s+(north|south|east|west|main)?\s*lanes\s+(are\s+)?closed/.test(d) || /road\s+closed/.test(d)) {
    parts.push("All lanes closed");
  } else if (/(\d+|two|three|multiple)\s+lanes\s+(are\s+)?closed/.test(d)) {
    parts.push("Multiple lanes closed");
  } else if (/(left|right|center)\s+lane\s+(is\s+)?closed/.test(d)) {
    const m = d.match(/(left|right|center)\s+lane\s+(is\s+)?closed/);
    parts.push(`${m ? m[1][0].toUpperCase() + m[1].slice(1) : "Travel"} lane closed`);
  } else if (/lane\s+(is\s+)?blocked|blocking\s+(a\s+)?lane/.test(d)) {
    parts.push("Lane blocked");
  } else if (/ramp.*closed/.test(d)) {
    parts.push("Ramp closed");
  } else if (/shoulder\s+(is\s+)?closed/.test(d)) {
    const m = d.match(/(left|right)\s+shoulder/);
    parts.push(m ? `${m[1][0].toUpperCase() + m[1].slice(1)} shoulder closed` : "Shoulder closed");
  }

  const cleanType = type
    .replace(/Vehicle Accident/i, "Crash")
    .replace(/Traffic Incident/i, "Incident")
    .replace(/Work Zone/i, "Work zone")
    .trim();

  if (parts.length > 0) {
    return `${parts[0]} · ${cleanType}`;
  }
  if (/crash|accident|collision/.test(d)) return "Crash reported · Expect delays";
  if (/disabled\s+vehicle/.test(d)) return "Disabled vehicle · Watch for slowdowns";
  if (/debris/.test(d)) return "Debris on roadway";
  if (severity === "workzone") return "Active work zone";
  return cleanType || "Traffic delay reported";
}

function scoreIncident(
  severity: IncidentSeverity,
  corridor: CorridorKey,
  type: string,
  desc: string
): { score: number; isHighImpact: boolean } {
  const d = `${type} ${desc}`.toLowerCase();
  let score = 0;

  if (severity === "major") score += 60;
  else if (severity === "minor") score += 20;
  else score += 10;

  const primaryCorridor = corridor !== "NoVA";
  if (primaryCorridor) score += 25;

  const allClosed = /all\s+(north|south|east|west|main)?\s*lanes\s+(are\s+)?closed|road\s+closed/.test(d);
  const travelLaneBlocked = /(left|right|center|multiple|two|three|\d+)\s+lanes?\s+(is\s+|are\s+)?(closed|blocked)|blocking\s+(a\s+)?lane/.test(d);
  const shoulderOnly = /shoulder\s+(is\s+)?closed/.test(d) && !travelLaneBlocked && !allClosed;
  const isCrash = /crash|accident|collision|overturned|fire|multi-vehicle/.test(d);
  const isHeavyDelay = /major\s+delay|heavy\s+delay|backed\s+up|stopped\s+traffic|miles?\s+of\s+delay/.test(d);

  if (allClosed) score += 45;
  else if (travelLaneBlocked) score += 30;
  else if (shoulderOnly) score -= 12;

  if (isCrash) score += 22;
  if (isHeavyDelay) score += 18;
  if (severity === "workzone" && !allClosed && !travelLaneBlocked) score -= 15;

  const isHighImpact =
    severity === "major" ||
    (primaryCorridor && (allClosed || travelLaneBlocked || (isCrash && !shoulderOnly) || isHeavyDelay)) ||
    (allClosed && score >= 65);

  return { score, isHighImpact };
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 8000): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      cache: "no-store",
      headers: {
        "User-Agent": "MetroLiveDC/2.1 (Northern Virginia Commute Visualizer)",
        Accept: "application/json",
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let cachedTraffic: { at: number; payload: TrafficPayload } | null = null;
const TRAFFIC_TTL_MS = 45_000;

export async function getLiveTraffic(): Promise<TrafficPayload> {
  if (cachedTraffic && Date.now() - cachedTraffic.at < TRAFFIC_TTL_MS) {
    return cachedTraffic.payload;
  }

  const [minorRes, majorRes, workRes, camsRes] = await Promise.all([
    fetchJsonWithTimeout("https://511.vdot.virginia.gov/services/511/map/layers/map/incidents"),
    fetchJsonWithTimeout("https://511.vdot.virginia.gov/services/511/map/layers/map/hpIncidents"),
    fetchJsonWithTimeout("https://511.vdot.virginia.gov/services/511/map/layers/map/acon"),
    fetchJsonWithTimeout("https://511.vdot.virginia.gov/services/511/map/layers/map/cams", 10000),
  ]);

  const incidents: TrafficIncident[] = [];
  const seenIds = new Set<string>();
  const seenDedupeKeys = new Set<string>();

  const ingestIncidents = (fc: any, severity: IncidentSeverity, highwayOnly = false) => {
    const features = Array.isArray(fc?.features) ? fc.features : [];
    for (const f of features) {
      const coords = f?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const lon = Number(coords[0]);
      const lat = Number(coords[1]);
      if (!inNova(lat, lon)) continue;
      const p = f.properties || {};
      const route = String(p.route || "").trim();
      const desc = String(p.message_511 || p.description || p.location_description || "").trim();
      const corridor = classifyCorridor(route, desc);
      if (highwayOnly && corridor === "NoVA") continue;
      const id = String(f.id || p.id || `${severity}-${lat.toFixed(4)}-${lon.toFixed(4)}`);
      if (seenIds.has(id)) continue;

      const mileMarker = p.mrm != null && String(p.mrm) !== "0" ? String(p.mrm) : undefined;
      const type = String(p.type || (severity === "workzone" ? "Work Zone" : "Traffic Incident"));
      const location = String(p.location || p.location_description || route || "Northern Virginia").trim();

      // Deduplicate overlapping VDOT reports on the same route + mile marker / rounded location
      const dedupeKey = `${corridor}|${(route || corridor).toUpperCase()}|${mileMarker || `${lat.toFixed(2)},${lon.toFixed(2)}`}`;
      if (seenDedupeKeys.has(dedupeKey)) continue;
      seenIds.add(id);
      seenDedupeKeys.add(dedupeKey);

      const shortImpact = buildShortImpact(type, desc, severity);
      const { score, isHighImpact } = scoreIncident(severity, corridor, type, desc);

      incidents.push({
        id,
        severity,
        type,
        route: route || corridor,
        corridor,
        location,
        description: desc || location || "Active traffic event reported by VDOT 511.",
        shortImpact,
        impactScore: score,
        isHighImpact,
        lat,
        lon,
        mileMarker,
      });
    }
  };

  ingestIncidents(majorRes, "major", false);
  ingestIncidents(minorRes, "minor", false);
  ingestIncidents(workRes, "workzone", true);

  // Sort incidents by impact score descending
  incidents.sort((a, b) => b.impactScore - a.impactScore);

  const highImpactAll = incidents.filter((i) => i.isHighImpact);
  const topIncidents = highImpactAll.slice(0, 5);
  const topIds = new Set(topIncidents.map((i) => i.id));
  const minorIncidents = incidents.filter((i) => !topIds.has(i.id));

  const CORRIDOR_LIST: CorridorKey[] = ["I-66", "I-495", "I-395", "I-95", "Dulles/267"];
  const corridors: CorridorIncidentStatus[] = CORRIDOR_LIST.map((corridor) => {
    const items = incidents.filter((i) => i.corridor === corridor);
    const highCount = items.filter((i) => i.isHighImpact).length;
    const minorCount = items.length - highCount;
    return {
      corridor,
      highCount,
      minorCount,
      status: highCount > 0 ? "major" : minorCount > 0 ? "minor" : "clear",
    };
  });

  const impactedCorridors = corridors.filter((c) => c.highCount > 0).map((c) => c.corridor);
  let headline: string;
  if (highImpactAll.length > 0) {
    const corrText = impactedCorridors.length > 0 ? ` on ${impactedCorridors.slice(0, 3).join(" & ")}` : "";
    const minorPart = minorIncidents.length > 0 ? ` · ${minorIncidents.length} minor` : "";
    headline = `${highImpactAll.length} high-impact delay${highImpactAll.length > 1 ? "s" : ""}${corrText}${minorPart}`;
  } else if (minorIncidents.length > 0) {
    headline = `Major corridors clear · ${minorIncidents.length} minor incident${minorIncidents.length > 1 ? "s" : ""}`;
  } else {
    headline = "All NoVA corridors clear right now";
  }

  const summary: IncidentSummary = {
    headline,
    highImpactCount: highImpactAll.length,
    minorCount: minorIncidents.length,
    corridors,
    topIncidents,
    minorIncidents,
  };

  // Parse active VDOT CCTV cameras along I-66, I-495, I-95, I-395, Dulles/267
  const rawCams: TrafficCamera[] = [];
  const camFeatures = Array.isArray(camsRes?.features) ? camsRes.features : [];
  for (const f of camFeatures) {
    const coords = f?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!inNova(lat, lon)) continue;
    const p = f.properties || {};
    if (p.problem_stream === true) continue;
    const imageUrl = String(p.image_url || "").trim();
    if (!imageUrl.startsWith("https://")) continue;
    const route = String(p.route || "").trim();
    const description = String(p.description || "").trim();
    const corridor = classifyCorridor(route, description);
    if (corridor === "NoVA") continue;

    const httpsUrl = typeof p.https_url === "string" && p.https_url.startsWith("https://") ? p.https_url : undefined;
    const iosUrl = typeof p.ios_url === "string" && p.ios_url.startsWith("https://") ? p.ios_url : undefined;

    rawCams.push({
      id: String(p.id || p.guid || p.name || f.id),
      name: String(p.name || p.id || ""),
      route: route || corridor,
      corridor,
      description: description || route || corridor,
      jurisdiction: String(p.jurisdiction || "Northern Virginia"),
      lat,
      lon,
      imageUrl,
      streamUrl: httpsUrl || iosUrl,
      iosStreamUrl: iosUrl || httpsUrl,
      mileMarker: Number.isFinite(Number(p.mrm)) && Number(p.mrm) > 0 ? Number(p.mrm) : undefined,
    });
  }

  // Spatial declutter: keep well-spaced cameras (~1.1 km min spacing) so corridors look crisp
  rawCams.sort((a, b) => a.corridor.localeCompare(b.corridor) || (a.mileMarker ?? 0) - (b.mileMarker ?? 0));
  const cameras: TrafficCamera[] = [];
  const MIN_DEG_SQ = 0.011 * 0.011;
  for (const cam of rawCams) {
    const tooClose = cameras.some(
      (c) => (c.lat - cam.lat) ** 2 + (c.lon - cam.lon) ** 2 < MIN_DEG_SQ
    );
    if (!tooClose) cameras.push(cam);
    if (cameras.length >= 90) break;
  }

  const majorCount = incidents.filter((i) => i.severity === "major").length;
  const minorCount = incidents.filter((i) => i.severity === "minor").length;
  const workCount = incidents.filter((i) => i.severity === "workzone").length;

  const payload: TrafficPayload = {
    updatedAt: new Date().toISOString(),
    incidents,
    cameras,
    summary,
    counts: {
      incidents: incidents.length,
      major: majorCount,
      minor: minorCount,
      workzones: workCount,
      highImpact: highImpactAll.length,
      cameras: cameras.length,
    },
    source: "VDOT 511 Virginia",
  };

  cachedTraffic = { at: Date.now(), payload };
  return payload;
}
