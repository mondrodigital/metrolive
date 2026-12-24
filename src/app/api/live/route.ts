import { NextResponse } from "next/server";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import type { LineCode, LivePayload, LiveTrain, ServiceAlert } from "@/lib/types";

export const dynamic = "force-dynamic";

const GTFS_TO_LINE: Record<string, LineCode> = {
  RED: "RD",
  ORANGE: "OR",
  SILVER: "SV",
  BLUE: "BL",
  YELLOW: "YL",
  GREEN: "GR",
};

const VALID_LINES = new Set<LineCode>(["RD", "OR", "SV", "BL", "YL", "GR"]);

const TERMINALS: Record<LineCode, [string, string]> = {
  RD: ["Shady Grove", "Glenmont"],
  OR: ["Vienna", "New Carrollton"],
  SV: ["Ashburn", "Downtown Largo"],
  BL: ["Franconia-Springfield", "Downtown Largo"],
  YL: ["Huntington", "Greenbelt"],
  GR: ["Branch Ave", "Greenbelt"],
};

interface WmataTrainPosition {
  TrainId?: string;
  TrainNumber?: string;
  CarCount?: number;
  DirectionNum?: number;
  LineCode?: string | null;
  ServiceType?: string;
}

let cache: { at: number; payload: LivePayload } | null = null;
let alertsCache: { at: number; alerts: ServiceAlert[] } | null = null;
let trainPosCache: { at: number; byId: Map<string, WmataTrainPosition>; byNum: Map<string, WmataTrainPosition> } | null = null;

function simulated(reason: string, alerts: ServiceAlert[] = []): LivePayload {
  return {
    mode: "simulated",
    updatedAt: new Date().toISOString(),
    trains: [],
    alerts,
    reason,
  };
}

function cleanTrainNumber(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const s = String(raw).trim();
  if (!s || s === "000" || /^0+$/.test(s)) return undefined;
  return s;
}

function parsePlateCarCount(plate: string | null | undefined): number | undefined {
  if (!plate) return undefined;
  const m = String(plate).trim().match(/^([2468])_/);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 2 && n <= 8 ? n : undefined;
}

async function fetchServiceAlerts(key: string): Promise<ServiceAlert[]> {
  if (alertsCache && Date.now() - alertsCache.at < 45_000) {
    return alertsCache.alerts;
  }
  try {
    const res = await fetch("https://api.wmata.com/Incidents.svc/json/Incidents", {
      headers: { api_key: key },
      cache: "no-store",
    });
    if (!res.ok) return alertsCache?.alerts ?? [];
    const json = (await res.json()) as {
      Incidents?: Array<{
        IncidentID?: string;
        LinesAffected?: string;
        IncidentType?: string;
        Description?: string;
        DateUpdated?: string;
      }>;
    };
    const alerts: ServiceAlert[] = [];
    for (const item of json.Incidents || []) {
      const rawLines = String(item.LinesAffected || "")
        .split(/[;,\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is LineCode => VALID_LINES.has(s as LineCode));
      const lines = Array.from(new Set(rawLines));
      if (!lines.length && !item.Description) continue;
      alerts.push({
        id: String(item.IncidentID || `alert-${alerts.length}`),
        lines,
        incidentType: String(item.IncidentType || "Alert"),
        description: String(item.Description || "").trim(),
        updatedAt: String(item.DateUpdated || new Date().toISOString()),
      });
    }
    alertsCache = { at: Date.now(), alerts };
    return alerts;
  } catch {
    return alertsCache?.alerts ?? [];
  }
}

async function fetchTrainPositions(
  key: string,
): Promise<{ byId: Map<string, WmataTrainPosition>; byNum: Map<string, WmataTrainPosition> }> {
  if (trainPosCache && Date.now() - trainPosCache.at < 5_000) {
    return { byId: trainPosCache.byId, byNum: trainPosCache.byNum };
  }
  try {
    const res = await fetch(
      "https://api.wmata.com/TrainPositions/TrainPositions?contentType=json",
      {
        headers: { api_key: key },
        cache: "no-store",
      },
    );
    if (!res.ok) {
      return trainPosCache
        ? { byId: trainPosCache.byId, byNum: trainPosCache.byNum }
        : { byId: new Map(), byNum: new Map() };
    }
    const json = (await res.json()) as { TrainPositions?: WmataTrainPosition[] };
    const byId = new Map<string, WmataTrainPosition>();
    const byNum = new Map<string, WmataTrainPosition>();
    for (const tp of json.TrainPositions || []) {
      if (tp.TrainId) byId.set(String(tp.TrainId).trim(), tp);
      const num = cleanTrainNumber(tp.TrainNumber);
      if (num) byNum.set(num, tp);
    }
    trainPosCache = { at: Date.now(), byId, byNum };
    return { byId, byNum };
  } catch {
    return trainPosCache
      ? { byId: trainPosCache.byId, byNum: trainPosCache.byNum }
      : { byId: new Map(), byNum: new Map() };
  }
}

async function fetchVehiclePositions(key: string): Promise<LiveTrain[]> {
  const [response, tpMaps] = await Promise.all([
    fetch("https://api.wmata.com/gtfs/rail-gtfsrt-vehiclepositions.pb", {
      headers: { api_key: key },
      cache: "no-store",
    }),
    fetchTrainPositions(key),
  ]);
  if (!response.ok) {
    throw new Error(`vehicle positions ${response.status}`);
  }
  const buffer = new Uint8Array(await response.arrayBuffer());
  const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);
  const trains: LiveTrain[] = [];
  for (const entity of feed.entity) {
    const vehicle = entity.vehicle;
    if (!vehicle?.position) continue;
    const route = vehicle.trip?.routeId || "";
    const line = GTFS_TO_LINE[route];
    if (!line) continue;
    const lat = vehicle.position.latitude;
    const lon = vehicle.position.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const dir = vehicle.trip?.directionId === 1 ? -1 : 1;

    const vehId = String(vehicle.vehicle?.id || entity.id || "").trim();
    const gtfsLabel = cleanTrainNumber(vehicle.vehicle?.label);
    const tp = tpMaps.byId.get(vehId) || (gtfsLabel ? tpMaps.byNum.get(gtfsLabel) : undefined);

    const trainNumber = cleanTrainNumber(tp?.TrainNumber) || gtfsLabel;
    const tpCars =
      typeof tp?.CarCount === "number" && tp.CarCount >= 2 && tp.CarCount <= 8
        ? tp.CarCount
        : undefined;
    const cars = tpCars ?? parsePlateCarCount(vehicle.vehicle?.licensePlate) ?? 8;

    trains.push({
      id: vehId || entity.id,
      trainNumber,
      line,
      lat,
      lon,
      destination: dir === 1 ? TERMINALS[line][1] : TERMINALS[line][0],
      cars,
      direction: dir,
      serviceType: tp?.ServiceType || undefined,
    });
  }
  return trains;
}

export async function GET() {
  const key = process.env.WMATA_API_KEY;
  if (!key) {
    return NextResponse.json(simulated("no_key"));
  }
  if (cache && Date.now() - cache.at < 3500) {
    return NextResponse.json(cache.payload, { headers: { "Cache-Control": "no-store" } });
  }
  try {
    const [trains, alerts] = await Promise.all([
      fetchVehiclePositions(key),
      fetchServiceAlerts(key),
    ]);
    const payload: LivePayload = {
      mode: trains.length ? "live" : "simulated",
      updatedAt: new Date().toISOString(),
      trains,
      alerts,
      reason: trains.length ? undefined : "empty_feed",
    };
    cache = { at: Date.now(), payload };
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch {
    const alerts = await fetchServiceAlerts(key).catch(() => []);
    const payload = simulated("upstream_error", alerts);
    cache = { at: Date.now(), payload };
    return NextResponse.json(payload);
  }
}
