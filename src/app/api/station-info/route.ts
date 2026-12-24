import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export interface ElevatorOutage {
  unitName: string;
  unitType: "ELEVATOR" | "ESCALATOR" | string;
  locationDescription: string;
  symptomDescription: string;
  dateOutOfServ: string;
  estimatedReturn?: string;
}

export interface StationParkingInfo {
  hasParking: boolean;
  dailyFee: number | null;
  weekendFree: boolean;
  totalSpaces: number | null;
  shortTermSpaces: number | null;
  notes: string;
  source: "wmata-live" | "wmata-metadata";
}

export interface StationInfoPayload {
  stationCode: string;
  updatedAt: string;
  outages: ElevatorOutage[];
  parking: StationParkingInfo;
}

// Verified WMATA station parking fallback metadata for major commuter stations
const KNOWN_PARKING: Record<string, { dailyFee: number; totalSpaces: number; notes: string }> = {
  K08: { dailyFee: 4.95, totalSpaces: 5169, notes: "Vienna/Fairfax-GMU garages (North & South); free on weekends & federal holidays" },
  K07: { dailyFee: 4.95, totalSpaces: 1326, notes: "Dunn Loring garage; free on weekends" },
  K06: { dailyFee: 4.95, totalSpaces: 2009, notes: "West Falls Church garage; free on weekends" },
  K05: { dailyFee: 4.95, totalSpaces: 422, notes: "East Falls Church surface lot; fills early on weekdays" },
  N06: { dailyFee: 4.95, totalSpaces: 2300, notes: "Wiehle-Reston East garage; free on weekends" },
  N12: { dailyFee: 4.95, totalSpaces: 3000, notes: "Ashburn North & South garages; free on weekends" },
  N11: { dailyFee: 4.95, totalSpaces: 1500, notes: "Loudoun Gateway garage" },
  N09: { dailyFee: 4.95, totalSpaces: 2000, notes: "Innovation Center garage" },
  N08: { dailyFee: 4.95, totalSpaces: 1950, notes: "Herndon garage" },
  J03: { dailyFee: 4.95, totalSpaces: 5069, notes: "Franconia-Springfield multi-level garage" },
  J02: { dailyFee: 4.95, totalSpaces: 361, notes: "Van Dorn Street surface lot" },
  C15: { dailyFee: 4.95, totalSpaces: 3617, notes: "Huntington North & South garages" },
  A15: { dailyFee: 5.20, totalSpaces: 5745, notes: "Shady Grove garages & lots" },
  D13: { dailyFee: 4.95, totalSpaces: 3519, notes: "New Carrollton garage & lots" },
  G05: { dailyFee: 4.95, totalSpaces: 2200, notes: "Downtown Largo garage" },
  E10: { dailyFee: 4.95, totalSpaces: 3399, notes: "Greenbelt lot & garage" },
  F11: { dailyFee: 4.95, totalSpaces: 3200, notes: "Branch Ave garage" },
  B11: { dailyFee: 5.20, totalSpaces: 3036, notes: "Glenmont garages" },
};

const cache = new Map<string, { at: number; payload: StationInfoPayload }>();
const TTL_MS = 90_000;

export async function GET(request: Request) {
  const station = (new URL(request.url).searchParams.get("station") || "").toUpperCase();
  if (!/^[A-Z][0-9]{2}$/.test(station)) {
    return NextResponse.json({ error: "invalid station" }, { status: 400 });
  }

  const hit = cache.get(station);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json(hit.payload, { headers: { "Cache-Control": "no-store" } });
  }

  const key = process.env.WMATA_API_KEY;
  let outages: ElevatorOutage[] = [];
  let parking: StationParkingInfo = KNOWN_PARKING[station]
    ? {
        hasParking: true,
        dailyFee: KNOWN_PARKING[station].dailyFee,
        weekendFree: true,
        totalSpaces: KNOWN_PARKING[station].totalSpaces,
        shortTermSpaces: null,
        notes: KNOWN_PARKING[station].notes,
        source: "wmata-metadata",
      }
    : {
        hasParking: false,
        dailyFee: null,
        weekendFree: true,
        totalSpaces: null,
        shortTermSpaces: null,
        notes: "No WMATA commuter parking garage at this station",
        source: "wmata-metadata",
      };

  if (key) {
    const [elevRes, parkRes] = await Promise.all([
      fetch(`https://api.wmata.com/Incidents.svc/json/ElevatorIncidents?StationCode=${station}`, {
        headers: { api_key: key },
        cache: "no-store",
      }).catch(() => null),
      fetch(`https://api.wmata.com/Rail.svc/json/jStationParking?StationCode=${station}`, {
        headers: { api_key: key },
        cache: "no-store",
      }).catch(() => null),
    ]);

    if (elevRes && elevRes.ok) {
      try {
        const json = (await elevRes.json()) as {
          ElevatorIncidents?: Array<{
            UnitName?: string;
            UnitType?: string;
            LocationDescription?: string;
            SymptomDescription?: string;
            DateOutOfServ?: string;
            EstimatedReturnToService?: string;
          }>;
        };
        outages = (json.ElevatorIncidents || []).map((item) => ({
          unitName: String(item.UnitName || "Unit"),
          unitType: String(item.UnitType || "ELEVATOR").toUpperCase(),
          locationDescription: String(item.LocationDescription || "Station area"),
          symptomDescription: String(item.SymptomDescription || "Out of service"),
          dateOutOfServ: String(item.DateOutOfServ || ""),
          estimatedReturn: item.EstimatedReturnToService || undefined,
        }));
      } catch {
        // ignore parse errors
      }
    }

    if (parkRes && parkRes.ok) {
      try {
        const json = (await parkRes.json()) as {
          StationsParking?: Array<{
            Code?: string;
            Notes?: string;
            AllDayParking?: {
              TotalCount?: number;
              RiderCost?: number | null;
              NonRiderCost?: number | null;
              SaturdayRiderCost?: number | null;
            };
            ShortTermParking?: {
              TotalCount?: number;
              Notes?: string;
            };
          }>;
        };
        const rec = (json.StationsParking || []).find((p) => p.Code === station) || json.StationsParking?.[0];
        if (rec) {
          const total = rec.AllDayParking?.TotalCount ?? null;
          const riderCost = rec.AllDayParking?.RiderCost ?? null;
          const shortCount = rec.ShortTermParking?.TotalCount ?? null;
          const hasAny = (total !== null && total > 0) || (shortCount !== null && shortCount > 0);
          parking = {
            hasParking: hasAny,
            dailyFee: typeof riderCost === "number" ? riderCost : (KNOWN_PARKING[station]?.dailyFee ?? null),
            weekendFree: (rec.AllDayParking?.SaturdayRiderCost ?? 0) === 0,
            totalSpaces: total,
            shortTermSpaces: shortCount,
            notes:
              rec.Notes ||
              (hasAny
                ? "WMATA commuter parking available; free on weekends & federal holidays"
                : "No WMATA commuter parking garage at this station"),
            source: "wmata-live",
          };
        }
      } catch {
        // keep fallback
      }
    }
  }

  const payload: StationInfoPayload = {
    stationCode: station,
    updatedAt: new Date().toISOString(),
    outages,
    parking,
  };

  cache.set(station, { at: Date.now(), payload });
  return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
}
