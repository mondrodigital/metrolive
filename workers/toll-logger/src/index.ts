// Metro Live 5-Minute Background Historical Toll & Metro Logger
// Runs via Cloudflare Cron Trigger (*/5 * * * *) and writes directly to Supabase Postgres.

import { price66Out } from "../../../src/lib/toll-corridors";

/** Longitudes of I-495 and Gainesville, where a full trip on I-66 Outside ends. */
const FULL_TRIP_END = { EB: -77.2245, WB: -77.614 };

interface Fetcher {
  fetch(input: string | Request): Promise<Response>;
}

interface Env {
  SUPABASE_URL: string;
  SUPABASE_KEY: string;
  INGEST_SECRET: string;
  METRO_LIVE?: Fetcher;
}

type ReversibleDir = "NB" | "SB" | "REVERSING";

interface MetroSnapshot {
  totalTrains: number;
  byLine: Record<string, number>;
  alertCount: number;
  mode: "live" | "simulated";
}

interface TollHistoryPoint {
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
  metro?: MetroSnapshot;
  source?: "cron" | "request";
}

const DOW_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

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
  const dow = DOW_MAP[weekday] ?? 1;
  const isWeekday = !["Sat", "Sun"].includes(weekday);
  const hour = Number(parts.hour || 0) % 24;
  const minute = Number(parts.minute || 0);
  const mins = hour * 60 + minute;
  const datePicked = `${parts.month}/${parts.day}/${parts.year}`;
  const isoDate = `${parts.year}-${parts.month}-${parts.day}`;
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour >= 12 ? "PM" : "AM";
  const timePicked = `${String(h12).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${ampm}`;
  return { weekday, dow, isWeekday, hour, minute, mins, datePicked, isoDate, timePicked };
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTransurban() {
  const res = await fetchWithTimeout("https://www.expresslanes.com/maps-api/infra-price-confirmed-all", {
    headers: { Accept: "application/json", "User-Agent": "MetroLiveLogger/1.0" },
  });
  if (!res.ok) throw new Error(`Transurban ${res.status}`);
  const json = (await res.json()) as {
    response?: Array<{ od: string; price: string; road: string; direction: string; status: string }>;
  };
  const rows = json.response || [];
  let revNbOpen = 0;
  let revSbOpen = 0;
  const i495N: number[] = [];
  const i495S: number[] = [];
  const i395Open: number[] = [];
  const i95Open: number[] = [];

  for (const row of rows) {
    const p = parseFloat(row.price);
    if (!Number.isFinite(p)) continue;
    const st = String(row.status || "open").toLowerCase();
    if (st !== "open") continue;
    if (row.road === "495") {
      if (row.direction === "N") i495N.push(p);
      else if (row.direction === "S") i495S.push(p);
    } else if (row.road === "395") {
      if (row.direction === "N") revNbOpen++;
      else if (row.direction === "S") revSbOpen++;
      i395Open.push(p);
    } else if (row.road === "95") {
      if (row.direction === "N") revNbOpen++;
      else if (row.direction === "S") revSbOpen++;
      i95Open.push(p);
    }
  }

  const revDir: ReversibleDir =
    revNbOpen > 0 && revSbOpen === 0
      ? "NB"
      : revSbOpen > 0 && revNbOpen === 0
      ? "SB"
      : revNbOpen > revSbOpen
      ? "NB"
      : revSbOpen > revNbOpen
      ? "SB"
      : "REVERSING";

  return {
    i495NB: i495N.length ? Math.max(...i495N) : null,
    i495SB: i495S.length ? Math.max(...i495S) : null,
    i395Price: revDir !== "REVERSING" && i395Open.length ? Math.max(...i395Open) : null,
    i95Price: revDir !== "REVERSING" && i95Open.length ? Math.max(...i95Open) : null,
    revDir,
  };
}

async function fetchI66Outside() {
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
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    },
    body: body.toString(),
  });
  if (!res.ok) throw new Error(`I66Out ${res.status}`);
  const json = (await res.json()) as {
    success?: boolean;
    data?: {
      curl_response?: {
        rates?: Array<{
          rateEndDate?: string;
          gantry?: { gantryId?: number; vehicleClasses?: Array<{ rateAmountTag?: number }> };
        }>;
      };
    };
  };
  const byGantry: Record<number, { rate: number; end: string }> = {};
  for (const r of json?.data?.curl_response?.rates || []) {
    const gid = r?.gantry?.gantryId;
    const amt = r?.gantry?.vehicleClasses?.[0]?.rateAmountTag;
    const end = r?.rateEndDate || "";
    if (gid == null || typeof amt !== "number") continue;
    if (!byGantry[gid] || end > byGantry[gid].end) {
      byGantry[gid] = { rate: amt, end };
    }
  }
  // Each gantry charges its own rate, so the full trip is the sum of the ones it passes. This is
  // the same rule the app uses. With any gantry missing, save nothing instead of a low number.
  return {
    i66OutEB: price66Out(401, FULL_TRIP_END.EB, byGantry),
    i66OutWB: price66Out(417, FULL_TRIP_END.WB, byGantry),
  };
}

async function fetchI66Inside(et: ReturnType<typeof getEasternParts>) {
  // VDOT I-66 Inside the Beltway peak windows: Mon-Fri 5:30-9:30 AM EB, 3:00-7:00 PM WB
  const isEbPeak = et.isWeekday && et.mins >= 5 * 60 + 30 && et.mins < 9 * 60 + 30;
  const isWbPeak = et.isWeekday && et.mins >= 15 * 60 && et.mins < 19 * 60;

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
      headers: { Accept: "application/json, text/plain, */*", "User-Agent": "MetroLiveLogger/1.0" },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { decToll?: number };
    return typeof json.decToll === "number" && Number.isFinite(json.decToll) ? json.decToll : null;
  };

  const segments: Record<string, number> = {};
  let i66InEB: number | null = isEbPeak ? null : 0;
  let i66InWB: number | null = isWbPeak ? null : 0;

  if (isEbPeak) {
    const pairs: Array<[number, number]> = [[1, 4], [1, 12], [1, 14], [1, 16]];
    const vals = await Promise.all(pairs.map(([b, e]) => queryPair(b, e, true).catch(() => null)));
    pairs.forEach(([b, e], i) => {
      if (vals[i] !== null) segments[`EB-${b}-${e}`] = vals[i]!;
    });
    const valid = vals.filter((v): v is number => v !== null);
    i66InEB = segments["EB-1-16"] ?? (valid.length ? Math.max(...valid) : null);
  }

  if (isWbPeak) {
    const pairs: Array<[number, number]> = [[16, 12], [16, 11], [16, 4]];
    const vals = await Promise.all(pairs.map(([b, e]) => queryPair(b, e, false).catch(() => null)));
    pairs.forEach(([b, e], i) => {
      if (vals[i] !== null) segments[`WB-${b}-${e}`] = vals[i]!;
    });
    const valid = vals.filter((v): v is number => v !== null);
    i66InWB = segments["WB-16-4"] ?? (valid.length ? Math.max(...valid) : null);
  }

  return { i66InEB, i66InWB, segments };
}

async function fetchMetroSnapshot(env: Env): Promise<MetroSnapshot | undefined> {
  try {
    const res = env.METRO_LIVE
      ? await env.METRO_LIVE.fetch("https://metro-live.internal/api/live")
      : await fetchWithTimeout("https://metro-live.mondro.workers.dev/api/live", {
          headers: { Accept: "application/json", "User-Agent": "MetroLiveLogger/1.0" },
        }, 6500);
    if (!res.ok) return undefined;
    const json = (await res.json()) as {
      mode?: "live" | "simulated";
      trains?: Array<{ line?: string }>;
      alerts?: unknown[];
    };
    const byLine: Record<string, number> = { RD: 0, OR: 0, SV: 0, BL: 0, YL: 0, GR: 0 };
    const trains = Array.isArray(json.trains) ? json.trains : [];
    for (const t of trains) {
      if (t.line && t.line in byLine) byLine[t.line]++;
    }
    return {
      totalTrains: trains.length,
      byLine,
      alertCount: Array.isArray(json.alerts) ? json.alerts.length : 0,
      mode: json.mode === "live" ? "live" : "simulated",
    };
  } catch {
    return undefined;
  }
}

async function runCollection(env: Env): Promise<{
  ok: boolean;
  storageBackend: "supabase-postgres";
  point: TollHistoryPoint;
  written: boolean;
  dbResult?: unknown;
  error?: string;
}> {
  const now = new Date();
  const ts = now.getTime();
  const et = getEasternParts(now);

  const [transurban, i66Out, i66In, metro] = await Promise.all([
    fetchTransurban().catch(() => ({
      i495NB: null,
      i495SB: null,
      i395Price: null,
      i95Price: null,
      revDir: "REVERSING" as ReversibleDir,
    })),
    fetchI66Outside().catch(() => ({ i66OutEB: null, i66OutWB: null })),
    fetchI66Inside(et).catch(() => ({ i66InEB: null, i66InWB: null, segments: {} })),
    fetchMetroSnapshot(env),
  ]);

  const point: TollHistoryPoint = {
    ts,
    i66OutEB: i66Out.i66OutEB,
    i66OutWB: i66Out.i66OutWB,
    i66InEB: i66In.i66InEB,
    i66InWB: i66In.i66InWB,
    ...(Object.keys(i66In.segments).length ? { i66InSegments: i66In.segments } : {}),
    i495NB: transurban.i495NB,
    i495SB: transurban.i495SB,
    i395Price: transurban.i395Price,
    i95Price: transurban.i95Price,
    revDir: transurban.revDir,
    ...(metro ? { metro } : {}),
    source: "cron",
  };

  if (!env.SUPABASE_URL || !env.SUPABASE_KEY || !env.INGEST_SECRET) {
    return {
      ok: false,
      storageBackend: "supabase-postgres",
      point,
      written: false,
      error: "Missing Supabase Worker secrets",
    };
  }

  const tollsPayload: Array<{
    corridor_id: string;
    direction: string;
    price: number;
    status: string;
    raw_json: Record<string, unknown>;
  }> = [];

  const pushToll = (
    corridor_id: string,
    direction: string,
    price: number | null,
    extra?: Record<string, unknown>
  ) => {
    if (price === null || !Number.isFinite(price)) return;
    tollsPayload.push({
      corridor_id,
      direction,
      price: Number(price.toFixed(2)),
      status: price === 0 && corridor_id === "i66-inside" ? "free-off-peak" : "tolling",
      raw_json: { source: "cron", revDir: point.revDir, ...(extra || {}) },
    });
  };

  pushToll(
    "i66-inside",
    "EB",
    point.i66InEB,
    point.i66InSegments ? { i66InSegments: point.i66InSegments } : undefined
  );
  pushToll(
    "i66-inside",
    "WB",
    point.i66InWB,
    point.i66InSegments ? { i66InSegments: point.i66InSegments } : undefined
  );
  pushToll("i66-outside", "EB", point.i66OutEB);
  pushToll("i66-outside", "WB", point.i66OutWB);
  pushToll("i495", "NB", point.i495NB);
  pushToll("i495", "SB", point.i495SB);
  if (point.i395Price !== null && Number.isFinite(point.i395Price)) {
    const dir = point.revDir === "NB" ? "NB" : point.revDir === "SB" ? "SB" : "REVERSING";
    pushToll("i395", dir, point.i395Price);
  }
  if (point.i95Price !== null && Number.isFinite(point.i95Price)) {
    const dir = point.revDir === "NB" ? "NB" : point.revDir === "SB" ? "SB" : "REVERSING";
    pushToll("i95", dir, point.i95Price);
  }

  const metroPayload = metro
    ? {
        active_trains: metro.totalTrains,
        alerts_count: metro.alertCount,
        lines_json: { byLine: metro.byLine, mode: metro.mode },
      }
    : null;

  const res = await fetchWithTimeout(`${env.SUPABASE_URL}/rest/v1/rpc/record_metrolive_snapshot`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      p_secret: env.INGEST_SECRET,
      p_ts: now.toISOString(),
      p_date_et: et.isoDate,
      p_hour_et: et.hour,
      p_minute_et: et.minute,
      p_dow_et: et.dow,
      p_tolls: tollsPayload,
      p_metro: metroPayload,
    }),
  }, 10000);

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return {
      ok: false,
      storageBackend: "supabase-postgres",
      point,
      written: false,
      error: `Supabase RPC ${res.status}: ${errText.slice(0, 200)}`,
    };
  }

  const dbResult = await res.json().catch(() => null);
  return { ok: true, storageBackend: "supabase-postgres", point, written: true, dbResult };
}

export default {
  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(runCollection(env));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/trigger") {
      const result = await runCollection(env);
      return Response.json(result, {
        status: result.ok ? 200 : 500,
        headers: { "Cache-Control": "no-store" },
      });
    }

    let stats: unknown = null;
    if (env.SUPABASE_URL && env.SUPABASE_KEY) {
      try {
        const res = await fetchWithTimeout(`${env.SUPABASE_URL}/rest/v1/rpc/get_metrolive_stats`, {
          method: "GET",
          headers: { apikey: env.SUPABASE_KEY, Accept: "application/json" },
        });
        if (res.ok) stats = await res.json();
      } catch {
        // ignore
      }
    }

    return Response.json(
      {
        worker: "metro-live-logger",
        cron: "*/5 * * * *",
        storageBackend: "supabase-postgres",
        stats,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  },
};
