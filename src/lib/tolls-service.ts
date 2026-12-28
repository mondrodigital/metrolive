import { getCloudflareContext } from "@opennextjs/cloudflare";
import {
  CORRIDOR_GEOMETRY,
  GANTRIES_66_OUT,
  price66Out,
  INTERCHANGES_66_IN,
  OD_395_PAIRS,
  OD_495_PAIRS,
  OD_95_PAIRS,
  type CorridorId,
  type Od495Pair,
} from "./toll-corridors";

export type CorridorStatus = "tolling" | "free-off-peak" | "closed" | "unavailable";
export type ReversibleDir = "NB" | "SB" | "REVERSING";

export interface TollSegment {
  id: string;
  entryLabel: string;
  exitLabel: string;
  price: number | null;
  status: CorridorStatus;
  entryLat: number;
  entryLng: number;
  exitLat: number;
  exitLng: number;
  odCode?: string;
}

export interface CorridorDirectionData {
  code: "EB" | "WB" | "NB" | "SB";
  label: string;
  status: CorridorStatus;
  statusNote: string;
  headlinePrice: number | null;
  headlineRoute: string;
  minPrice: number | null;
  maxPrice: number | null;
  segments: TollSegment[];
}

export interface TollPill {
  id: string;
  corridorId: CorridorId;
  corridorTag: string;
  directionGroup: "eb-nb" | "wb-sb";
  label: string;
  price: number | null;
  status: CorridorStatus;
  lon: number;
  lat: number;
}

export interface CorridorLive {
  id: CorridorId;
  name: string;
  shortName: string;
  operator: string;
  sourceUrl: string;
  status: CorridorStatus;
  statusNote: string;
  reversibleDir?: ReversibleDir;
  updatedAt: string | null;
  coordinates: [number, number][];
  ebOrNb: CorridorDirectionData;
  wbOrSb: CorridorDirectionData;
  /** Set when this road has had no fresh price for a while. */
  outage?: { since: number | null };
}

export interface MetroHistorySnapshot {
  totalTrains: number;
  byLine: Record<string, number>;
  alertCount: number;
  mode: "live" | "simulated";
}

export interface TollHistoryPoint {
  ts: number;
  i66OutEB: number | null;
  i66OutWB: number | null;
  i66InEB: number | null;
  i66InWB: number | null;
  i66InSegments?: Record<string, number>;
  i495NB: number | null;
  i495SB: number | null;
  i395Price: number | null;
  i95Price: number | null;
  revDir: ReversibleDir;
  metro?: MetroHistorySnapshot;
  source?: "cron" | "request";
}

export interface CorridorPeakAnalytics {
  corridorId: CorridorId;
  corridorName: string;
  direction: "eb-nb" | "wb-sb";
  dirLabel: string;
  currentPrice: number | null;
  todayPeakPrice: number | null;
  todayPeakTs: number | null;
  todayPeakET: string | null;
  loggedCount: number;
  points: Array<{ ts: number; etTime: string; hourDecimal: number; price: number }>;
  typicalPattern: Array<{ hour: number; price: number }>;
  typicalPatternLabel: string;
}

export interface TollHistoryAnalyticsPayload {
  updatedAt: string;
  etDate: string;
  etClock: string;
  storageBackend: "supabase-postgres" | "memory";
  source: "supabase-postgres" | "memory";
  cronActive: boolean;
  totalSamples24h: number;
  totalSamplesToday: number;
  totalSamplesAllTime: number;
  daysLogged: number;
  latestMetro: MetroHistorySnapshot | null;
  history: TollHistoryPoint[];
  corridors: Record<string, CorridorPeakAnalytics>;
}

export interface TollsPayload {
  updatedAt: string;
  updatedAtET: string;
  etClock: string;
  corridors: CorridorLive[];
  pills: TollPill[];
  reversibleStatus: {
    direction: ReversibleDir;
    label: string;
    shortLabel: string;
  };
  history: TollHistoryPoint[];
  historySource: "supabase-postgres" | "memory";
  raw?: {
    i495ByOd: Record<string, { price: number; status: string; time: string; road?: string; direction?: string }>;
    i66OutByGantry: Record<number, { rate: number; end: string }>;
    i66InActiveDir: "EB" | "WB" | null;
    i66InRates: Record<string, number>;
    reversibleDir: ReversibleDir;
  };
}

let cachedTolls: { at: number; payload: TollsPayload } | null = null;
let memHistory: TollHistoryPoint[] = [];
const CACHE_TTL_MS = 30_000;
const HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SUPABASE_HISTORY_CACHE_TTL_MS = 60_000;

interface SupabaseConfig {
  url: string;
  key: string;
}

interface SupabaseStats {
  total_snapshots_all_time: number;
  total_toll_rows: number;
  days_logged: number;
  earliest_ts: string | null;
  latest_ts: string | null;
}

let cachedSupaHistory: {
  at: number;
  history: TollHistoryPoint[];
  stats: SupabaseStats | null;
  source: "supabase-postgres" | "memory";
} | null = null;

async function getSupabaseConfig(): Promise<SupabaseConfig | null> {
  try {
    const ctx = await getCloudflareContext({ async: true });
    const env = ctx?.env as Record<string, unknown> | undefined;
    const url = (typeof env?.SUPABASE_URL === "string" && env.SUPABASE_URL) || process.env.SUPABASE_URL || "";
    const key = (typeof env?.SUPABASE_KEY === "string" && env.SUPABASE_KEY) || process.env.SUPABASE_KEY || "";
    if (url && key) return { url, key };
  } catch {
    const url = process.env.SUPABASE_URL || "";
    const key = process.env.SUPABASE_KEY || "";
    if (url && key) return { url, key };
  }
  return null;
}

function normalizeHistoryPoint(raw: Record<string, unknown>): TollHistoryPoint {
  const rev = raw.revDir === "NB" || raw.revDir === "SB" ? raw.revDir : "REVERSING";
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  return {
    ts: Number(raw.ts || 0),
    i66OutEB: numOrNull(raw.i66OutEB),
    i66OutWB: numOrNull(raw.i66OutWB),
    i66InEB: numOrNull(raw.i66InEB),
    i66InWB: numOrNull(raw.i66InWB),
    ...(raw.i66InSegments && typeof raw.i66InSegments === "object"
      ? { i66InSegments: raw.i66InSegments as Record<string, number> }
      : {}),
    i495NB: numOrNull(raw.i495NB),
    i495SB: numOrNull(raw.i495SB),
    i395Price: numOrNull(raw.i395Price),
    i95Price: numOrNull(raw.i95Price),
    revDir: rev,
    ...(raw.metro && typeof raw.metro === "object"
      ? { metro: raw.metro as MetroHistorySnapshot }
      : {}),
    source: raw.source === "request" ? "request" : "cron",
  };
}

async function fetchSupabaseHistoryBundle(): Promise<{
  history: TollHistoryPoint[];
  stats: SupabaseStats | null;
  source: "supabase-postgres" | "memory";
}> {
  if (cachedSupaHistory && Date.now() - cachedSupaHistory.at < SUPABASE_HISTORY_CACHE_TTL_MS) {
    return {
      history: cachedSupaHistory.history,
      stats: cachedSupaHistory.stats,
      source: cachedSupaHistory.source,
    };
  }

  const cfg = await getSupabaseConfig();
  if (cfg) {
    try {
      const headers = { apikey: cfg.key, Accept: "application/json" };
      const [histRes, statsRes] = await Promise.all([
        fetchWithTimeout(`${cfg.url}/rest/v1/rpc/get_metrolive_history_24h`, { method: "GET", headers }, 6500),
        fetchWithTimeout(`${cfg.url}/rest/v1/rpc/get_metrolive_stats`, { method: "GET", headers }, 6500),
      ]);

      let list: TollHistoryPoint[] = [];
      let stats: SupabaseStats | null = null;
      if (histRes.ok) {
        const parsed = await histRes.json();
        if (Array.isArray(parsed)) {
          list = parsed
            .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object" && "ts" in p))
            .map(normalizeHistoryPoint)
            .filter((p) => p.ts > 0);
        }
      }
      if (statsRes.ok) {
        const parsedStats = await statsRes.json();
        if (parsedStats && typeof parsedStats === "object") {
          stats = parsedStats as SupabaseStats;
        }
      }

      if (histRes.ok || statsRes.ok) {
        memHistory = list;
        cachedSupaHistory = { at: Date.now(), history: list, stats, source: "supabase-postgres" };
        return { history: list, stats, source: "supabase-postgres" };
      }
    } catch {
      // fall through to memory
    }
  }

  const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
  return {
    history: memHistory.filter((p) => p.ts >= cutoff),
    stats: null,
    source: "memory",
  };
}

export async function getTollHistoryOnly(): Promise<{
  history: TollHistoryPoint[];
  source: "supabase-postgres" | "memory";
}> {
  const { history, source } = await fetchSupabaseHistoryBundle();
  return { history, source };
}


// Explicitly labeled typical weekday rush-hour reference patterns (never presented as logged live data)
const TYPICAL_RUSH_PATTERNS: Record<string, Array<{ hour: number; price: number }>> = {
  "i66-inside:eb-nb": [
    { hour: 5, price: 0 }, { hour: 5.5, price: 4 }, { hour: 6.5, price: 11 },
    { hour: 7.5, price: 21 }, { hour: 8.25, price: 28 }, { hour: 9, price: 16 },
    { hour: 9.5, price: 0 }, { hour: 12, price: 0 }, { hour: 17, price: 0 }, { hour: 22, price: 0 },
  ],
  "i66-inside:wb-sb": [
    { hour: 5, price: 0 }, { hour: 9, price: 0 }, { hour: 14.5, price: 0 },
    { hour: 15, price: 5 }, { hour: 16, price: 12 }, { hour: 17.25, price: 22 },
    { hour: 18.25, price: 14 }, { hour: 19, price: 0 }, { hour: 22, price: 0 },
  ],
  "i66-outside:eb-nb": [
    { hour: 5, price: 4.5 }, { hour: 6.5, price: 9 }, { hour: 7.75, price: 17.5 },
    { hour: 8.5, price: 14 }, { hour: 10, price: 6 }, { hour: 14, price: 5.5 },
    { hour: 17.5, price: 8.5 }, { hour: 21, price: 4.5 },
  ],
  "i66-outside:wb-sb": [
    { hour: 5, price: 4 }, { hour: 8, price: 6.5 }, { hour: 12, price: 5 },
    { hour: 15.5, price: 10 }, { hour: 17.25, price: 18 }, { hour: 18.5, price: 12 },
    { hour: 21, price: 4 },
  ],
  "i495:eb-nb": [
    { hour: 5, price: 5 }, { hour: 7.5, price: 14 }, { hour: 8.5, price: 17 },
    { hour: 11, price: 8.5 }, { hour: 15.5, price: 12 }, { hour: 17.25, price: 19 },
    { hour: 19.5, price: 9 }, { hour: 22, price: 5.5 },
  ],
  "i495:wb-sb": [
    { hour: 5, price: 5 }, { hour: 7.75, price: 15 }, { hour: 10, price: 8.5 },
    { hour: 14.5, price: 10 }, { hour: 17.25, price: 21 }, { hour: 19, price: 11 },
    { hour: 22, price: 5.5 },
  ],
  "i395:eb-nb": [
    { hour: 5, price: 3.5 }, { hour: 7.5, price: 12 }, { hour: 8.25, price: 16 },
    { hour: 10, price: 5 }, { hour: 14, price: 4 }, { hour: 20, price: 3.5 },
  ],
  "i395:wb-sb": [
    { hour: 11, price: 4 }, { hour: 15.5, price: 9 }, { hour: 17.25, price: 15 },
    { hour: 18.5, price: 10 }, { hour: 21, price: 3.5 },
  ],
  "i95:eb-nb": [
    { hour: 5, price: 9 }, { hour: 7.25, price: 24 }, { hour: 8.25, price: 29 },
    { hour: 10, price: 14 }, { hour: 16, price: 16 }, { hour: 21, price: 10 },
  ],
  "i95:wb-sb": [
    { hour: 11, price: 12 }, { hour: 15.5, price: 22 }, { hour: 17.25, price: 32 },
    { hour: 18.75, price: 20 }, { hour: 21, price: 11 },
  ],
};

function formatEtTime(ts: number): { etTime: string; etDate: string; hourDecimal: number } {
  const d = new Date(ts);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour || 0) % 24;
  const minute = Number(parts.minute || 0);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour >= 12 ? "PM" : "AM";
  return {
    etTime: `${h12}:${String(minute).padStart(2, "0")} ${ampm} ET`,
    etDate: `${parts.year}-${parts.month}-${parts.day}`,
    hourDecimal: Number((hour + minute / 60).toFixed(2)),
  };
}

export async function getTollHistoryAnalytics(): Promise<TollHistoryAnalyticsPayload> {
  const now = new Date();
  const et = getEasternParts(now);
  const isoToday = `${et.datePicked.slice(6, 10)}-${et.datePicked.slice(0, 2)}-${et.datePicked.slice(3, 5)}`;
  const bundle = await fetchSupabaseHistoryBundle();
  const list24h = bundle.history;
  const todayList = list24h.filter((p) => formatEtTime(p.ts).etDate === isoToday);
  const source: "supabase-postgres" | "memory" = bundle.source;
  const totalSamplesAllTime = bundle.stats?.total_snapshots_all_time ?? list24h.length;
  const daysLogged = bundle.stats?.days_logged ?? (list24h.length > 0 ? 1 : 0);

  const latestMetro =
    [...list24h].reverse().find((p) => p.metro)?.metro ?? null;
  const cronActive = list24h.some((p) => p.source === "cron") || totalSamplesAllTime > 0;

  const specs: Array<{
    key: string;
    corridorId: CorridorId;
    corridorName: string;
    direction: "eb-nb" | "wb-sb";
    dirLabel: string;
    pick: (p: TollHistoryPoint) => number | null;
  }> = [
    { key: "i66-inside:eb-nb", corridorId: "i66-inside", corridorName: "I-66 Inside", direction: "eb-nb", dirLabel: "EB → DC", pick: (p) => p.i66InEB },
    { key: "i66-inside:wb-sb", corridorId: "i66-inside", corridorName: "I-66 Inside", direction: "wb-sb", dirLabel: "WB → 495", pick: (p) => p.i66InWB },
    { key: "i66-outside:eb-nb", corridorId: "i66-outside", corridorName: "I-66 Outside", direction: "eb-nb", dirLabel: "EB → 495", pick: (p) => p.i66OutEB },
    { key: "i66-outside:wb-sb", corridorId: "i66-outside", corridorName: "I-66 Outside", direction: "wb-sb", dirLabel: "WB → Gainesville", pick: (p) => p.i66OutWB },
    { key: "i495:eb-nb", corridorId: "i495", corridorName: "I-495 Express", direction: "eb-nb", dirLabel: "Northbound", pick: (p) => p.i495NB },
    { key: "i495:wb-sb", corridorId: "i495", corridorName: "I-495 Express", direction: "wb-sb", dirLabel: "Southbound", pick: (p) => p.i495SB },
    { key: "i395:eb-nb", corridorId: "i395", corridorName: "I-395 Express", direction: "eb-nb", dirLabel: "Reversible NB", pick: (p) => (p.revDir === "NB" ? p.i395Price : null) },
    { key: "i395:wb-sb", corridorId: "i395", corridorName: "I-395 Express", direction: "wb-sb", dirLabel: "Reversible SB", pick: (p) => (p.revDir === "SB" ? p.i395Price : null) },
    { key: "i95:eb-nb", corridorId: "i95", corridorName: "I-95 Express", direction: "eb-nb", dirLabel: "Reversible NB", pick: (p) => (p.revDir === "NB" ? p.i95Price : null) },
    { key: "i95:wb-sb", corridorId: "i95", corridorName: "I-95 Express", direction: "wb-sb", dirLabel: "Reversible SB", pick: (p) => (p.revDir === "SB" ? p.i95Price : null) },
  ];

  const corridors: Record<string, CorridorPeakAnalytics> = {};
  const sourceSeries = todayList.length >= 2 ? todayList : list24h;

  for (const sp of specs) {
    const pts = sourceSeries
      .map((p) => {
        const val = sp.pick(p);
        if (val === null || !Number.isFinite(val)) return null;
        const info = formatEtTime(p.ts);
        return { ts: p.ts, etTime: info.etTime, hourDecimal: info.hourDecimal, price: val };
      })
      .filter((x): x is { ts: number; etTime: string; hourDecimal: number; price: number } => x !== null);

    let peakPt: { ts: number; etTime: string; price: number } | null = null;
    for (const pt of pts) {
      if (!peakPt || pt.price > peakPt.price) {
        peakPt = pt;
      }
    }

    corridors[sp.key] = {
      corridorId: sp.corridorId,
      corridorName: sp.corridorName,
      direction: sp.direction,
      dirLabel: sp.dirLabel,
      currentPrice: pts.length ? pts[pts.length - 1].price : null,
      todayPeakPrice: peakPt ? peakPt.price : null,
      todayPeakTs: peakPt ? peakPt.ts : null,
      todayPeakET: peakPt ? peakPt.etTime : null,
      loggedCount: pts.length,
      points: pts,
      typicalPattern: TYPICAL_RUSH_PATTERNS[sp.key] || [],
      typicalPatternLabel: "Typical rush-hour pattern",
    };
  }

  return {
    updatedAt: now.toISOString(),
    etDate: isoToday,
    etClock: et.etClock,
    storageBackend: source,
    source,
    cronActive,
    totalSamples24h: list24h.length,
    totalSamplesToday: todayList.length,
    totalSamplesAllTime: Math.max(totalSamplesAllTime, list24h.length),
    daysLogged: Math.max(daysLogged, list24h.length > 0 ? 1 : 0),
    latestMetro,
    history: list24h,
    corridors,
  };
}

function getEasternParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const weekday = parts.weekday || "Mon";
  const isWeekday = !["Sat", "Sun"].includes(weekday);
  const hour = Number(parts.hour || 0) % 24;
  const minute = Number(parts.minute || 0);
  const mins = hour * 60 + minute;
  const datePicked = `${parts.month}/${parts.day}/${parts.year}`;
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour >= 12 ? "PM" : "AM";
  const timePicked = `${String(h12).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${ampm}`;
  const etClock = `${h12}:${String(minute).padStart(2, "0")} ${ampm} ET`;
  return { weekday, isWeekday, hour, minute, mins, datePicked, timePicked, etClock };
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6500): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

const HOUR_MS = 60 * 60_000;

/** Age of an Eastern "YYYY-MM-DD HH:00:00" stamp. The feed only gives the hour, so allow for that. */
function feedAgeMs(stamp: string): number {
  const at = Date.parse(`${stamp.replace(" ", "T")}Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value])
  );
  const now = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
  return Number.isFinite(at) ? now - at : 0;
}

/** 1. Transurban Express Lanes: I-495, I-395, and I-95 (single live fetch) */
async function fetchTransurbanAll(): Promise<{
  i495: CorridorLive;
  i395: CorridorLive;
  i95: CorridorLive;
  pills: TollPill[];
  byOd: Record<string, { price: number; status: string; time: string; road?: string; direction?: string }>;
  reversibleDir: ReversibleDir;
}> {
  const byOd: Record<string, { price: number; status: string; time: string; road?: string; direction?: string }> = {};
  let updatedAt: string | null = null;
  let ok = false;
  let revNbOpen = 0;
  let revSbOpen = 0;

  try {
    const res = await fetchWithTimeout("https://www.expresslanes.com/maps-api/infra-price-confirmed-all", {
      headers: { Accept: "application/json", "User-Agent": "MetroLiveDC/2.0" },
    });
    if (res.ok) {
      const json = (await res.json()) as {
        error?: string;
        response?: Array<{ od: string; price: string; road: string; time: string; direction: string; status: string }>;
      };
      if (json && Array.isArray(json.response)) {
        ok = true;
        for (const row of json.response) {
          const p = parseFloat(row.price);
          if (!Number.isFinite(p)) continue;
          const st = String(row.status || "open").toLowerCase();
          byOd[row.od] = { price: p, status: st, time: row.time || "", road: row.road, direction: row.direction };
          if (!updatedAt && row.time) updatedAt = row.time;
          if ((row.road === "395" || row.road === "95") && st === "open") {
            if (row.direction === "N") revNbOpen++;
            else if (row.direction === "S") revSbOpen++;
          }
        }
      }
    }
  } catch {
    ok = false;
  }
  if (ok && updatedAt && feedAgeMs(updatedAt) > HOUR_MS + STALE_MS) {
    ok = false;
  }

  const reversibleDir: ReversibleDir =
    revNbOpen > 0 && revSbOpen === 0
      ? "NB"
      : revSbOpen > 0 && revNbOpen === 0
      ? "SB"
      : revNbOpen > revSbOpen
      ? "NB"
      : revSbOpen > revNbOpen
      ? "SB"
      : "REVERSING";

  const buildPairsDir = (
    prefix: string,
    pairsAll: Od495Pair[],
    dir: "N" | "S",
    dirLabel: string,
    headlineMatcher: (s: TollSegment) => boolean,
    isReversible: boolean
  ): CorridorDirectionData => {
    const pairs = pairsAll.filter((p) => p.dir === dir);
    const segments: TollSegment[] = [];
    for (const pair of pairs) {
      const odCode = pair.ods[0];
      const hit = odCode ? byOd[odCode] : undefined;
      const isClosed = hit?.status === "closed";
      segments.push({
        id: `${prefix}-${pair.entryId}-${pair.exitId}`,
        entryLabel: pair.entryLabel,
        exitLabel: pair.exitLabel,
        price: ok && hit && !isClosed ? hit.price : null,
        status: !ok ? "unavailable" : isClosed ? "closed" : hit ? "tolling" : "unavailable",
        entryLat: pair.entryLat,
        entryLng: pair.entryLng,
        exitLat: pair.exitLat,
        exitLng: pair.exitLng,
        odCode,
      });
    }
    const openSegs = segments.filter((s) => s.status === "tolling" && s.price !== null);
    const validPrices = openSegs.map((s) => s.price as number);
    const headlineSeg = openSegs.find(headlineMatcher) || openSegs[Math.floor(openSegs.length / 2)] || segments[0];
    const dirStatus: CorridorStatus = !ok ? "unavailable" : validPrices.length > 0 ? "tolling" : "closed";
    const oppNote =
      reversibleDir === "NB"
        ? "Closed · NB Open → DC"
        : reversibleDir === "SB"
        ? "Closed · SB Open → South"
        : "Reversing direction";

    return {
      code: dir === "N" ? "NB" : "SB",
      label: dirLabel,
      status: dirStatus,
      statusNote:
        dirStatus === "unavailable"
          ? "Transurban feed unavailable"
          : dirStatus === "closed"
          ? oppNote
          : isReversible
          ? `Reversible ${dir === "N" ? "NB" : "SB"} Open (live)`
          : "24/7 dynamic tolling (live)",
      headlinePrice: dirStatus === "tolling" ? (headlineSeg?.price ?? (validPrices.length ? Math.max(...validPrices) : null)) : null,
      headlineRoute: headlineSeg ? `${shortRamp(headlineSeg.entryLabel)} → ${shortRamp(headlineSeg.exitLabel)}` : prefix,
      minPrice: validPrices.length ? Math.min(...validPrices) : null,
      maxPrice: validPrices.length ? Math.max(...validPrices) : null,
      segments,
    };
  };

  // I-495
  const nb495 = buildPairsDir(
    "495",
    OD_495_PAIRS,
    "N",
    "Northbound (Springfield → Tysons)",
    (s) => s.entryLabel.includes("Interstate 66") && (s.exitLabel.includes("George Wash") || s.exitLabel.includes("Route 7")),
    false
  );
  const sb495 = buildPairsDir(
    "495",
    OD_495_PAIRS,
    "S",
    "Southbound (Tysons → Springfield)",
    (s) => (s.entryLabel.includes("Georg") || s.entryLabel.includes("Route 7")) && s.exitLabel.includes("Interstate 66"),
    false
  );

  const findSeg = (dir: CorridorDirectionData, entrySub: string, exitSub: string) =>
    dir.segments.find((s) => s.entryLabel.includes(entrySub) && s.exitLabel.includes(exitSub));

  const nbTysons = findSeg(nb495, "Interstate 66", "Route 7");
  const nbSpring66 = findSeg(nb495, "Braddock", "Interstate 66") || findSeg(nb495, "Van Dorn", "Interstate 66");
  const sbTysons66 = findSeg(sb495, "Route 7", "Interstate 66") || findSeg(sb495, "Georg", "Interstate 66");
  const sb66Spring = findSeg(sb495, "Interstate 66", "Braddock") || findSeg(sb495, "Interstate 66", "Van Dorn");

  // I-395 (reversible)
  const nb395 = buildPairsDir(
    "395",
    OD_395_PAIRS,
    "N",
    "Northbound (Edsall → Pentagon / DC)",
    (s) => s.entryLabel.includes("Edsall") || s.entryLabel.includes("Shirlington"),
    true
  );
  const sb395 = buildPairsDir(
    "395",
    OD_395_PAIRS,
    "S",
    "Southbound (DC / Pentagon → Edsall)",
    (s) => s.entryLabel.includes("Washington") && (s.exitLabel.includes("Edsall") || s.exitLabel.includes("Seminary")),
    true
  );

  // I-95 (reversible)
  const nb95 = buildPairsDir(
    "95",
    OD_95_PAIRS,
    "N",
    "Northbound (Stafford → Springfield)",
    (s) => s.entryLabel.includes("Garrisonville") || s.entryLabel.includes("Dumfries") || s.entryLabel.includes("Dale"),
    true
  );
  const sb95 = buildPairsDir(
    "95",
    OD_95_PAIRS,
    "S",
    "Southbound (Springfield → Stafford)",
    (s) => (s.entryLabel.includes("Edsall") || s.entryLabel.includes("495")) && (s.exitLabel.includes("Dale") || s.exitLabel.includes("Opitz") || s.exitLabel.includes("Garrisonville")),
    true
  );

  const pills: TollPill[] = [
    {
      id: "pill-495-nb-tysons",
      corridorId: "i495",
      corridorTag: "495 NB",
      directionGroup: "eb-nb",
      label: "I-66 → Tysons",
      price: nbTysons?.price ?? nb495.headlinePrice,
      status: nb495.status,
      lon: -77.223,
      lat: 38.918,
    },
    {
      id: "pill-495-nb-south",
      corridorId: "i495",
      corridorTag: "495 NB",
      directionGroup: "eb-nb",
      label: "Springfield → I-66",
      price: nbSpring66?.price ?? nb495.minPrice,
      status: nb495.status,
      lon: -77.225,
      lat: 38.828,
    },
    {
      id: "pill-495-sb-tysons",
      corridorId: "i495",
      corridorTag: "495 SB",
      directionGroup: "wb-sb",
      label: "Tysons → I-66",
      price: sbTysons66?.price ?? sb495.headlinePrice,
      status: sb495.status,
      lon: -77.223,
      lat: 38.918,
    },
    {
      id: "pill-495-sb-south",
      corridorId: "i495",
      corridorTag: "495 SB",
      directionGroup: "wb-sb",
      label: "I-66 → Springfield",
      price: sb66Spring?.price ?? sb495.minPrice,
      status: sb495.status,
      lon: -77.225,
      lat: 38.828,
    },
    {
      id: "pill-395-nb",
      corridorId: "i395",
      corridorTag: "395 NB",
      directionGroup: "eb-nb",
      label: nb395.status === "tolling" ? "Edsall → DC" : "Closed (SB Open)",
      price: nb395.headlinePrice,
      status: nb395.status,
      lon: -77.092,
      lat: 38.838,
    },
    {
      id: "pill-395-sb",
      corridorId: "i395",
      corridorTag: "395 SB",
      directionGroup: "wb-sb",
      label: sb395.status === "tolling" ? "DC → Edsall" : "Closed (NB Open)",
      price: sb395.headlinePrice,
      status: sb395.status,
      lon: -77.092,
      lat: 38.838,
    },
    {
      id: "pill-95-nb",
      corridorId: "i95",
      corridorTag: "95 NB",
      directionGroup: "eb-nb",
      label: nb95.status === "tolling" ? "Dale City → 495" : "Closed (SB Open)",
      price: nb95.headlinePrice,
      status: nb95.status,
      lon: -77.245,
      lat: 38.698,
    },
    {
      id: "pill-95-sb",
      corridorId: "i95",
      corridorTag: "95 SB",
      directionGroup: "wb-sb",
      label: sb95.status === "tolling" ? "495 → Dale City" : "Closed (NB Open)",
      price: sb95.headlinePrice,
      status: sb95.status,
      lon: -77.245,
      lat: 38.698,
    },
  ];

  const revNote =
    reversibleDir === "NB"
      ? "NB Open → DC (Reversible)"
      : reversibleDir === "SB"
      ? "SB Open → South (Reversible)"
      : "Reversing direction";

  const i495: CorridorLive = {
    id: "i495",
    name: "I-495 Express Lanes",
    shortName: "I-495",
    operator: "Transurban",
    sourceUrl: "https://www.expresslanes.com",
    status: ok ? "tolling" : "unavailable",
    statusNote: ok ? "24/7 live dynamic tolling" : "Upstream feed unavailable",
    updatedAt,
    coordinates: CORRIDOR_GEOMETRY.i495,
    ebOrNb: nb495,
    wbOrSb: sb495,
  };

  const i395: CorridorLive = {
    id: "i395",
    name: "I-395 Express Lanes",
    shortName: "I-395",
    operator: "Transurban",
    sourceUrl: "https://www.expresslanes.com",
    status: !ok ? "unavailable" : reversibleDir === "REVERSING" ? "closed" : "tolling",
    statusNote: ok ? revNote : "Upstream feed unavailable",
    reversibleDir,
    updatedAt,
    coordinates: CORRIDOR_GEOMETRY.i395,
    ebOrNb: nb395,
    wbOrSb: sb395,
  };

  const i95: CorridorLive = {
    id: "i95",
    name: "I-95 Express Lanes",
    shortName: "I-95",
    operator: "Transurban",
    sourceUrl: "https://www.expresslanes.com",
    status: !ok ? "unavailable" : reversibleDir === "REVERSING" ? "closed" : "tolling",
    statusNote: ok ? revNote : "Upstream feed unavailable",
    reversibleDir,
    updatedAt,
    coordinates: CORRIDOR_GEOMETRY.i95,
    ebOrNb: nb95,
    wbOrSb: sb95,
  };

  return { i495, i395, i95, pills, byOd, reversibleDir };
}

/** 2. I-66 Inside the Beltway (VDOT vai66tolls.com) */
async function fetchI66Inside(): Promise<{
  corridor: CorridorLive;
  pills: TollPill[];
  activeDir: "EB" | "WB" | null;
  rates: Record<string, number>;
}> {
  const et = getEasternParts();
  // Peak windows: Mon-Fri 5:30-9:30 AM EB, 3:00-7:00 PM WB
  const isEbPeak = et.isWeekday && et.mins >= 5 * 60 + 30 && et.mins < 9 * 60 + 30;
  const isWbPeak = et.isWeekday && et.mins >= 15 * 60 && et.mins < 19 * 60;
  const activeDir: "EB" | "WB" | null = isEbPeak ? "EB" : isWbPeak ? "WB" : null;

  const rates: Record<string, number> = {};
  let fetchOk = true;

  const queryPair = async (bId: number, eId: number, isEast: boolean): Promise<number | null> => {
    const qs = new URLSearchParams({
      handler: "TollCalcPartial",
      bIntId: String(bId),
      eIntId: String(eId),
      datePicked: et.datePicked,
      timePicked: et.timePicked,
      rbEastVal: String(isEast),
      isCurrent: "true",
    });
    const res = await fetchWithTimeout(`https://vai66tolls.com/Index?${qs.toString()}`, {
      headers: { Accept: "application/json, text/plain, */*", "User-Agent": "MetroLiveDC/1.0" },
    });
    if (!res.ok) return null;
    const text = await res.text();
    const json = JSON.parse(text) as { decToll?: number };
    return typeof json.decToll === "number" && Number.isFinite(json.decToll) ? json.decToll : null;
  };

  const ebPairs: Array<[number, number]> = [
    [1, 4],  // I-495 -> Rt 7
    [1, 12], // I-495 -> Ballston / Fairfax Dr
    [1, 14], // I-495 -> Rosslyn
    [1, 16], // I-495 -> Washington DC
  ];
  const wbPairs: Array<[number, number]> = [
    [16, 12], // DC -> Ballston
    [16, 11], // DC -> Wash Blvd
    [16, 4],  // DC -> Rt 7 / I-495
  ];

  if (isEbPeak) {
    try {
      const results = await Promise.all(ebPairs.map(([b, e]) => queryPair(b, e, true).catch(() => null)));
      ebPairs.forEach(([b, e], i) => {
        if (results[i] !== null) rates[`EB-${b}-${e}`] = results[i]!;
      });
      if (results.every((r) => r === null)) fetchOk = false;
    } catch {
      fetchOk = false;
    }
  } else if (isWbPeak) {
    try {
      const results = await Promise.all(wbPairs.map(([b, e]) => queryPair(b, e, false).catch(() => null)));
      wbPairs.forEach(([b, e], i) => {
        if (results[i] !== null) rates[`WB-${b}-${e}`] = results[i]!;
      });
      if (results.every((r) => r === null)) fetchOk = false;
    } catch {
      fetchOk = false;
    }
  }

  const buildSegs = (pairs: Array<[number, number]>, dir: "EB" | "WB", isPeak: boolean): TollSegment[] =>
    pairs.map(([b, e]) => {
      const bInfo = INTERCHANGES_66_IN[b];
      const eInfo = INTERCHANGES_66_IN[e];
      const price = !isPeak ? 0 : rates[`${dir}-${b}-${e}`] ?? null;
      return {
        id: `66in-${dir}-${b}-${e}`,
        entryLabel: bInfo?.shortName || String(b),
        exitLabel: eInfo?.shortName || String(e),
        price,
        status: !isPeak ? "free-off-peak" : price !== null ? "tolling" : "unavailable",
        entryLat: bInfo?.lat ?? 38.885,
        entryLng: bInfo?.lon ?? -77.22,
        exitLat: eInfo?.lat ?? 38.893,
        exitLng: eInfo?.lon ?? -77.055,
      };
    });

  const ebSegs = buildSegs(ebPairs, "EB", isEbPeak);
  const wbSegs = buildSegs(wbPairs, "WB", isWbPeak);
  const ebPrices = ebSegs.map((s) => s.price).filter((p): p is number => p !== null);
  const wbPrices = wbSegs.map((s) => s.price).filter((p): p is number => p !== null);

  const ebHeadline = !isEbPeak ? 0 : rates["EB-1-16"] ?? (ebPrices.length ? Math.max(...ebPrices) : null);
  const wbHeadline = !isWbPeak ? 0 : rates["WB-16-4"] ?? (wbPrices.length ? Math.max(...wbPrices) : null);
  const ebHolidayFree = isEbPeak && fetchOk && ebPrices.length > 0 && ebPrices.every((p) => p === 0);
  const wbHolidayFree = isWbPeak && fetchOk && wbPrices.length > 0 && wbPrices.every((p) => p === 0);
  const ebActive = isEbPeak && !ebHolidayFree;
  const wbActive = isWbPeak && !wbHolidayFree;

  const ebDir: CorridorDirectionData = {
    code: "EB",
    label: "Eastbound (I-495 → DC)",
    status: !ebActive ? "free-off-peak" : fetchOk && ebPrices.length ? "tolling" : "unavailable",
    statusNote: ebHolidayFree
      ? "Free right now (holiday / no active toll)"
      : isEbPeak
      ? "Peak EB tolling (Mon–Fri 5:30–9:30 AM ET)"
      : "Free off-peak (tolls Mon–Fri 5:30–9:30 AM ET)",
    headlinePrice: ebHeadline,
    headlineRoute: "I-495 → DC",
    minPrice: ebPrices.length ? Math.min(...ebPrices) : null,
    maxPrice: ebPrices.length ? Math.max(...ebPrices) : null,
    segments: ebSegs,
  };

  const wbDir: CorridorDirectionData = {
    code: "WB",
    label: "Westbound (DC → I-495)",
    status: !wbActive ? "free-off-peak" : fetchOk && wbPrices.length ? "tolling" : "unavailable",
    statusNote: wbHolidayFree
      ? "Free right now (holiday / no active toll)"
      : isWbPeak
      ? "Peak WB tolling (Mon–Fri 3:00–7:00 PM ET)"
      : "Free off-peak (tolls Mon–Fri 3:00–7:00 PM ET)",
    headlinePrice: wbHeadline,
    headlineRoute: "DC → I-495",
    minPrice: wbPrices.length ? Math.min(...wbPrices) : null,
    maxPrice: wbPrices.length ? Math.max(...wbPrices) : null,
    segments: wbSegs,
  };

  const overallStatus: CorridorStatus =
    ebActive || wbActive ? (fetchOk ? "tolling" : "unavailable") : "free-off-peak";
  const overallNote = ebHolidayFree || wbHolidayFree
    ? "Free right now (holiday / off-peak)"
    : ebActive
    ? "Peak EB tolling active (5:30–9:30 AM ET)"
    : wbActive
    ? "Peak WB tolling active (3:00–7:00 PM ET)"
    : "Free (off-peak — tolls Mon–Fri 5:30–9:30 AM EB, 3–7 PM WB)";

  const pills: TollPill[] = [
    {
      id: "pill-66in-eb",
      corridorId: "i66-inside",
      corridorTag: "I-66 In EB",
      directionGroup: "eb-nb",
      label: "I-495 → DC",
      price: ebDir.headlinePrice,
      status: ebDir.status,
      lon: -77.125,
      lat: 38.884,
    },
    {
      id: "pill-66in-wb",
      corridorId: "i66-inside",
      corridorTag: "I-66 In WB",
      directionGroup: "wb-sb",
      label: "DC → I-495",
      price: wbDir.headlinePrice,
      status: wbDir.status,
      lon: -77.125,
      lat: 38.884,
    },
  ];

  return {
    corridor: {
      id: "i66-inside",
      name: "I-66 Inside the Beltway",
      shortName: "I-66 Inside",
      operator: "VDOT",
      sourceUrl: "https://vai66tolls.com",
      status: overallStatus,
      statusNote: overallNote,
      updatedAt: et.etClock,
      coordinates: CORRIDOR_GEOMETRY["i66-inside"],
      ebOrNb: ebDir,
      wbOrSb: wbDir,
    },
    pills,
    activeDir,
    rates,
  };
}

/** How long a price can be reused, or go without an update, before we say it's missing. */
const STALE_MS = 30 * 60_000;
let lastGood66Out: { at: number; updatedAt: string | null; byGantry: Record<number, { rate: number; end: string }> } | null = null;

/** 3. I-66 Outside the Beltway (66 Express Mobility Partners) */
async function fetchI66Outside(): Promise<{
  corridor: CorridorLive;
  pills: TollPill[];
  byGantry: Record<number, { rate: number; end: string }>;
}> {
  const byGantry: Record<number, { rate: number; end: string }> = {};
  let ok = false;
  let updatedAt: string | null = null;

  try {
    const body = new URLSearchParams({
      action: "api_call",
      "data[starting_gantry_id]": "401",
      "data[ending_gantry_id]": "411",
      "data[middle_ending_gantry_id]": "",
      "data[first_ending_gantry_id]": "",
      "data[xvWr]": "1",
      "data[response]": "",
    });
    const res = await fetchWithTimeout("https://ride66express.com/wp-content/themes/i66/theme-ajax.php", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        Origin: "https://ride66express.com",
        Referer: "https://ride66express.com/plan-your-trip/",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      },
      body: body.toString(),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        success?: boolean;
        data?: {
          date?: string;
          curl_response?: {
            rates?: Array<{
              rateEndDate?: string;
              gantry?: { gantryId?: number; vehicleClasses?: Array<{ rateAmountTag?: number }> };
            }>;
          };
        };
      };
      const rates = json?.data?.curl_response?.rates || [];
      if (json?.success && rates.length > 0) {
        ok = true;
        updatedAt = json.data?.date || null;
        for (const r of rates) {
          const gid = r?.gantry?.gantryId;
          const amt = r?.gantry?.vehicleClasses?.[0]?.rateAmountTag;
          const end = r?.rateEndDate || "";
          if (gid == null || typeof amt !== "number") continue;
          if (!byGantry[gid] || end > byGantry[gid].end) {
            byGantry[gid] = { rate: amt, end };
          }
        }
      }
    }
  } catch {
    ok = false;
  }

  if (ok && Object.keys(byGantry).length) {
    lastGood66Out = { at: Date.now(), updatedAt, byGantry: { ...byGantry } };
  } else {
    ok = false;
    // A short gap shouldn't blank the price, but an old one is never passed off as current
    if (lastGood66Out && Date.now() - lastGood66Out.at < STALE_MS) {
      ok = true;
      updatedAt = lastGood66Out.updatedAt;
      Object.assign(byGantry, lastGood66Out.byGantry);
    }
  }

  // Each gantry charges its own rate, so a trip costs the sum of the ones it passes
  const END_LON = { E: -77.2245, W: -77.614 };
  const tripPrice = (entryId: number, exitLon: number) => (ok ? price66Out(entryId, exitLon, byGantry) : null);

  const buildDir = (dir: "E" | "W"): CorridorDirectionData => {
    // 425 is the last westbound gantry, not a place to get on
    const gantries = GANTRIES_66_OUT.filter((g) => g.dir === dir && g.id !== 425);
    const segments: TollSegment[] = gantries.map((g) => {
      const price = tripPrice(g.id, END_LON[dir]);
      return {
        id: `66out-${g.id}`,
        entryLabel: g.shortLabel,
        exitLabel: dir === "E" ? "I-495" : "Gainesville",
        price,
        status: price === null ? "unavailable" : "tolling",
        entryLat: g.lat,
        entryLng: g.lon,
        exitLat: dir === "E" ? 38.8855 : 38.7955,
        exitLng: dir === "E" ? -77.2215 : -77.614,
      };
    });
    const valid = segments.map((s) => s.price).filter((p): p is number => p !== null);
    const headline = tripPrice(dir === "E" ? 401 : 417, END_LON[dir]);
    return {
      code: dir === "E" ? "EB" : "WB",
      label: dir === "E" ? "Eastbound (Gainesville → I-495)" : "Westbound (I-495 → Gainesville)",
      status: !ok ? "unavailable" : valid.length ? "tolling" : "unavailable",
      statusNote: ok ? "24/7 dynamic gantry tolling (live)" : "66 Express feed unavailable",
      headlinePrice: headline ?? (valid.length ? Math.max(...valid) : null),
      headlineRoute: dir === "E" ? "Gainesville → I-495" : "I-495 → Gainesville",
      minPrice: valid.length ? Math.min(...valid) : null,
      maxPrice: valid.length ? Math.max(...valid) : null,
      segments,
    };
  };

  const eb = buildDir("E");
  const wb = buildDir("W");

  const pills: TollPill[] = [
    {
      id: "pill-66out-eb-fairfax",
      corridorId: "i66-outside",
      corridorTag: "66 Out EB",
      directionGroup: "eb-nb",
      label: "US-50 / Fairfax → 495",
      price: tripPrice(410, END_LON.E) ?? eb.minPrice,
      status: eb.status,
      lon: -77.355,
      lat: 38.867,
    },
    {
      id: "pill-66out-eb-west",
      corridorId: "i66-outside",
      corridorTag: "66 Out EB",
      directionGroup: "eb-nb",
      label: "Gainesville → 495",
      price: eb.headlinePrice,
      status: eb.status,
      lon: -77.52,
      lat: 38.812,
    },
    {
      id: "pill-66out-wb-fairfax",
      corridorId: "i66-outside",
      corridorTag: "66 Out WB",
      directionGroup: "wb-sb",
      label: "I-495 → Fairfax",
      price: tripPrice(417, -77.36) ?? wb.minPrice,
      status: wb.status,
      lon: -77.31,
      lat: 38.867,
    },
    {
      id: "pill-66out-wb-west",
      corridorId: "i66-outside",
      corridorTag: "66 Out WB",
      directionGroup: "wb-sb",
      label: "I-495 → Gainesville",
      price: wb.headlinePrice,
      status: wb.status,
      lon: -77.52,
      lat: 38.812,
    },
  ];

  return {
    corridor: {
      id: "i66-outside",
      name: "I-66 Outside the Beltway",
      shortName: "I-66 Outside",
      operator: "66 Express",
      sourceUrl: "https://ride66express.com",
      status: ok ? "tolling" : "unavailable",
      statusNote: ok ? "24/7 live dynamic gantry tolling" : "Upstream feed unavailable",
      updatedAt,
      coordinates: CORRIDOR_GEOMETRY["i66-outside"],
      ebOrNb: eb,
      wbOrSb: wb,
    },
    pills,
    byGantry,
  };
}

function shortRamp(label: string): string {
  return label
    .replace("495 Express Lanes End/", "")
    .replace("495 Express Lanes Start/", "")
    .replace("George Wash. Mem. Pkwy.", "GW Pkwy")
    .replace("Georg Wash. Mem. Pkwy.", "GW Pkwy")
    .replace("Interstate 66", "I-66")
    .replace("Route 7 (Leesburg Pike)", "Rt 7 / Tysons")
    .replace("Jones Branch Drive/Route 123", "Rt 123")
    .replace("I-495/I-95 Near Van Dorn Street", "Springfield")
    .replace("I-495 Near Braddock Road", "Braddock Rd")
    .replace("I-395 Near Edsall Road", "Edsall Rd")
    .replace("Old Keene Mill Road/Route 644", "Old Keene Mill")
    .replace("Lee Highway (Route 29)", "Rt 29");
}

const BLIP_MS = 5 * 60_000;
interface Kept<T> {
  at: number;
  value: T;
}
let last66In: Kept<Awaited<ReturnType<typeof fetchI66Inside>>> | null = null;
let lastTransurban: Kept<Awaited<ReturnType<typeof fetchTransurbanAll>>> | null = null;

/** The new answer if it's good, otherwise the last good one while it's still recent. */
function keepBriefly<T>(last: Kept<T> | null, value: T, good: boolean): Kept<T> {
  if (good) return { at: Date.now(), value };
  return last && Date.now() - last.at < BLIP_MS ? last : { at: 0, value };
}

export async function getLiveTolls(includeRaw = false): Promise<TollsPayload> {
  if (cachedTolls && Date.now() - cachedTolls.at < CACHE_TTL_MS) {
    if (includeRaw) return cachedTolls.payload;
    const { raw: _raw, ...pub } = cachedTolls.payload;
    return pub;
  }

  const [r66Out, new66In, newTransurban] = await Promise.all([
    fetchI66Outside(),
    fetchI66Inside(),
    fetchTransurbanAll(),
  ]);
  // One missed answer shouldn't blank a price. These roads also open, close and switch direction, so not for long
  const r66In = (last66In = keepBriefly(last66In, new66In, new66In.corridor.status !== "unavailable")).value;
  const transurban = (lastTransurban = keepBriefly(
    lastTransurban,
    newTransurban,
    newTransurban.i495.status !== "unavailable"
  )).value;
  const now = new Date();
  const et = getEasternParts(now);

  const active395Price =
    transurban.reversibleDir === "NB"
      ? transurban.i395.ebOrNb.headlinePrice
      : transurban.reversibleDir === "SB"
      ? transurban.i395.wbOrSb.headlinePrice
      : null;
  const active95Price =
    transurban.reversibleDir === "NB"
      ? transurban.i95.ebOrNb.headlinePrice
      : transurban.reversibleDir === "SB"
      ? transurban.i95.wbOrSb.headlinePrice
      : null;

  const snap: TollHistoryPoint = {
    ts: now.getTime(),
    i66OutEB: r66Out.corridor.ebOrNb.headlinePrice,
    i66OutWB: r66Out.corridor.wbOrSb.headlinePrice,
    i66InEB: r66In.corridor.ebOrNb.headlinePrice,
    i66InWB: r66In.corridor.wbOrSb.headlinePrice,
    i495NB: transurban.i495.ebOrNb.headlinePrice,
    i495SB: transurban.i495.wbOrSb.headlinePrice,
    i395Price: active395Price,
    i95Price: active95Price,
    revDir: transurban.reversibleDir,
  };

  const { history: dbHistory, source: historySource } = await getTollHistoryOnly();
  const history = dbHistory.length > 0 ? dbHistory : [snap];

  // Say how long a road has been without a price, from the last one we logged
  const logged: Partial<Record<CorridorLive["id"], (p: TollHistoryPoint) => number | null>> = {
    "i66-outside": (p) => p.i66OutEB ?? p.i66OutWB,
    "i66-inside": (p) => p.i66InEB ?? p.i66InWB,
    i495: (p) => p.i495NB ?? p.i495SB,
    i395: (p) => p.i395Price,
    i95: (p) => p.i95Price,
  };
  const corridors = [r66Out.corridor, r66In.corridor, transurban.i495, transurban.i395, transurban.i95];
  for (const c of corridors) {
    if (c.status !== "unavailable") continue;
    const priced = dbHistory.filter((p) => logged[c.id]?.(p) != null);
    c.outage = { since: priced.length ? Math.max(...priced.map((p) => p.ts)) : null };
  }

  const reversibleStatus = {
    direction: transurban.reversibleDir,
    label:
      transurban.reversibleDir === "NB"
        ? "I-95/395 · NB Open → DC"
        : transurban.reversibleDir === "SB"
        ? "I-95/395 · SB Open → South"
        : "I-95/395 · Reversing",
    shortLabel:
      transurban.reversibleDir === "NB"
        ? "NB Open ↑"
        : transurban.reversibleDir === "SB"
        ? "SB Open ↓"
        : "Reversing",
  };

  const payload: TollsPayload = {
    updatedAt: now.toISOString(),
    updatedAtET: `${et.datePicked} ${et.etClock}`,
    etClock: et.etClock,
    corridors,
    pills: [...r66Out.pills, ...r66In.pills, ...transurban.pills],
    reversibleStatus,
    history,
    historySource,
    raw: {
      i495ByOd: transurban.byOd,
      i66OutByGantry: r66Out.byGantry,
      i66InActiveDir: r66In.activeDir,
      i66InRates: r66In.rates,
      reversibleDir: transurban.reversibleDir,
    },
  };

  cachedTolls = { at: Date.now(), payload };
  if (includeRaw) return payload;
  const { raw: _raw, ...pub } = payload;
  return pub;
}
