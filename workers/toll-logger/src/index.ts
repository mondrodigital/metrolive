// Metro Live 5-Minute Background Historical Toll & Metro Logger
// Runs via Cloudflare Cron Trigger (*/5 * * * *) and writes to shared TOLL_HISTORY_KV.

interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

interface Fetcher {
  fetch(input: string | Request): Promise<Response>;
}

interface Env {
  TOLL_HISTORY_KV: KVNamespace;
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

interface HourMetric {
  sum: number;
  max: number;
  n: number;
}

interface HourlyBucket {
  count: number;
  i66InEB: HourMetric;
  i66InWB: HourMetric;
  i66OutEB: HourMetric;
  i66OutWB: HourMetric;
  i495NB: HourMetric;
  i495SB: HourMetric;
  i395: HourMetric;
  i95: HourMetric;
}

interface HourlyStats {
  updatedAt: string;
  totalSamples: number;
  daysLogged: string[];
  byHour: Record<string, HourlyBucket>;
}

const HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const KV_24H_KEY = "history:24h";
const KV_HOURLY_KEY = "hourly-stats";
const DAILY_TTL_SEC = 35 * 24 * 60 * 60; // 35 days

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
  const isoDate = `${parts.year}-${parts.month}-${parts.day}`;
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour >= 12 ? "PM" : "AM";
  const timePicked = `${String(h12).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${ampm}`;
  return { weekday, isWeekday, hour, minute, mins, datePicked, isoDate, timePicked };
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
  const ebVals = Object.entries(byGantry)
    .filter(([id]) => Number(id) >= 401 && Number(id) <= 411)
    .map(([, v]) => v.rate);
  const wbVals = Object.entries(byGantry)
    .filter(([id]) => Number(id) >= 412 && Number(id) <= 425)
    .map(([, v]) => v.rate);

  return {
    i66OutEB: byGantry[401]?.rate ?? (ebVals.length ? Math.max(...ebVals) : null),
    i66OutWB: byGantry[417]?.rate ?? (wbVals.length ? Math.max(...wbVals) : null),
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

function emptyMetric(): HourMetric {
  return { sum: 0, max: 0, n: 0 };
}

function addMetric(m: HourMetric, val: number | null) {
  if (val === null || !Number.isFinite(val)) return;
  m.sum = Number((m.sum + val).toFixed(2));
  if (val > m.max) m.max = val;
  m.n += 1;
}

async function runCollection(env: Env, force = false): Promise<{ ok: boolean; point: TollHistoryPoint; written: boolean }> {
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

  // 1. Update rolling 24h key
  const cutoff = ts - HISTORY_MAX_AGE_MS;
  let list24h: TollHistoryPoint[] = [];
  const raw24 = await env.TOLL_HISTORY_KV.get(KV_24H_KEY);
  if (raw24) {
    try {
      const parsed = JSON.parse(raw24);
      if (Array.isArray(parsed)) {
        list24h = parsed.filter((p) => p && typeof p.ts === "number" && p.ts >= cutoff);
      }
    } catch {
      // ignore
    }
  }
  const last = list24h[list24h.length - 1];
  const minGapMs = force ? 15_000 : 4 * 60 * 1000;
  if (last && ts - last.ts < minGapMs) {
    return { ok: true, point, written: false };
  }
  list24h.push(point);
  if (list24h.length > 288) list24h = list24h.slice(list24h.length - 288);

  // 2. Update daily key history:YYYY-MM-DD (ET)
  const dayKey = `history:${et.isoDate}`;
  let dayList: TollHistoryPoint[] = [];
  const rawDay = await env.TOLL_HISTORY_KV.get(dayKey);
  if (rawDay) {
    try {
      const parsed = JSON.parse(rawDay);
      if (Array.isArray(parsed)) dayList = parsed;
    } catch {
      // ignore
    }
  }
  dayList.push(point);
  if (dayList.length > 320) dayList = dayList.slice(dayList.length - 320);

  // 3. Update compact hourly-stats rollup
  let stats: HourlyStats = {
    updatedAt: now.toISOString(),
    totalSamples: 0,
    daysLogged: [],
    byHour: {},
  };
  const rawStats = await env.TOLL_HISTORY_KV.get(KV_HOURLY_KEY);
  if (rawStats) {
    try {
      const parsed = JSON.parse(rawStats) as HourlyStats;
      if (parsed && parsed.byHour) stats = parsed;
    } catch {
      // ignore
    }
  }
  const hKey = String(et.hour);
  if (!stats.byHour[hKey]) {
    stats.byHour[hKey] = {
      count: 0,
      i66InEB: emptyMetric(),
      i66InWB: emptyMetric(),
      i66OutEB: emptyMetric(),
      i66OutWB: emptyMetric(),
      i495NB: emptyMetric(),
      i495SB: emptyMetric(),
      i395: emptyMetric(),
      i95: emptyMetric(),
    };
  }
  const bucket = stats.byHour[hKey];
  bucket.count += 1;
  addMetric(bucket.i66InEB, point.i66InEB);
  addMetric(bucket.i66InWB, point.i66InWB);
  addMetric(bucket.i66OutEB, point.i66OutEB);
  addMetric(bucket.i66OutWB, point.i66OutWB);
  addMetric(bucket.i495NB, point.i495NB);
  addMetric(bucket.i495SB, point.i495SB);
  addMetric(bucket.i395, point.i395Price);
  addMetric(bucket.i95, point.i95Price);

  stats.updatedAt = now.toISOString();
  stats.totalSamples = (stats.totalSamples || 0) + 1;
  if (!stats.daysLogged.includes(et.isoDate)) {
    stats.daysLogged.push(et.isoDate);
    if (stats.daysLogged.length > 90) stats.daysLogged = stats.daysLogged.slice(-90);
  }

  await Promise.all([
    env.TOLL_HISTORY_KV.put(KV_24H_KEY, JSON.stringify(list24h)),
    env.TOLL_HISTORY_KV.put(dayKey, JSON.stringify(dayList), { expirationTtl: DAILY_TTL_SEC }),
    env.TOLL_HISTORY_KV.put(KV_HOURLY_KEY, JSON.stringify(stats)),
  ]);

  return { ok: true, point, written: true };
}

export default {
  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(runCollection(env, false));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/trigger") {
      const result = await runCollection(env, true);
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    const rawStats = await env.TOLL_HISTORY_KV.get(KV_HOURLY_KEY);
    return Response.json(
      {
        worker: "metro-live-logger",
        cron: "*/5 * * * *",
        stats: rawStats ? JSON.parse(rawStats) : null,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  },
};
