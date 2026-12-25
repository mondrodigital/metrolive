"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { Map as MapLibreMap, MercatorCoordinate } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import * as THREE from "three";
import {
  bearing as geoBearing,
  cumulative,
  despikePath,
  formatDistance,
  formatEasternClock,
  haversine,
  nearestDistOnPath,
  samplePath,
} from "@/lib/geo";
import { Simulator, type SimTrain } from "@/lib/sim";
import {
  CAR_GAP,
  CAR_LEN,
  DEFAULT_CAR_COUNT,
  TRAIN_RAIL_ALT_M,
  VIVID_LINE_COLOR,
  makeCar,
} from "@/lib/train-model";
import {
  TollsPanel,
  heatColor,
  formatPrice,
  type TollSnapshot,
} from "@/components/TollsPanel";
import type { TollsPayload } from "@/lib/tolls-service";
import type { CorridorId } from "@/lib/toll-corridors";
import type { TrafficCamera, TrafficIncident, TrafficPayload } from "@/lib/traffic-service";
import type { CommutePayload } from "@/app/api/commute/route";
import ComparePanel from "@/components/ComparePanel";
import QuickGlanceStrip from "@/components/QuickGlanceStrip";
import type { SelectedAddress } from "@/components/AddressPicker";
import {
  emptySavedPlaces,
  loadSavedPlaces,
  saveSavedPlaces,
  type SavedPlacesStore,
} from "@/lib/saved-places";
import LiveCameraPlayer from "@/components/LiveCameraPlayer";
import PinnedStationsCard from "@/components/PinnedStationsCard";
import type { StationInfoPayload } from "@/app/api/station-info/route";
import type { Prediction } from "@/lib/types";
import {
  LINE_META,
  LINE_ORDER,
  type LineCode,
  type LivePayload,
  type Network,
  type ServiceAlert,
  type Station,
} from "@/lib/types";

type Mode = "live" | "simulated";

interface ViewTrain extends SimTrain {
  source: Mode;
}

interface LiveMotionState {
  dist: number;
  speed: number;
  cruiseSpeed: number;
  targetDist: number;
  lastTargetDist: number;
  lastMovedAt: number;
  lastPingAt: number;
  dwelling: boolean;
  line: LineCode;
  direction: 1 | -1;
  destination: string;
  cars: number;
  trainNumber?: string;
  serviceType?: string;
}

const LINE_LETTER: Record<LineCode, string> = {
  RD: "R",
  OR: "O",
  SV: "S",
  BL: "B",
  YL: "Y",
  GR: "G",
};

// Fixed DC origin for high-precision local-meter Three.js rendering (eliminates Float32 Mercator jitter!)
const ORIGIN_LNG_LAT: [number, number] = [-77.0369, 38.9072];

const TOLLS_CAMERA = {
  center: [-77.265, 38.882] as [number, number],
  zoom: 10.65,
  pitch: 44,
  bearing: -6,
};

// Car dimensions & 7000-series 3D model live in @/lib/train-model

/** Natural proportions up close (1.12x at z>=15.8), gently scaled up at overview so trains pop from a distance. */
function trainScaleFactor(z: number): number {
  const t = Math.max(0, Math.min(1, (15.8 - z) / 5.4));
  return 1.18 + t * 1.85;
}

/** Smooth cross-section boost at overview so 8-car line-colored trains stand out unmistakably from afar on desktop & mobile. */
function trainWidthBoost(z: number): number {
  const t = Math.max(0, Math.min(1, (15.8 - z) / 5.4));
  return 1.18 + t * 1.38;
}

/** Lateral right-hand track offset in meters so inbound & outbound trains pass side-by-side on parallel rails. */
function lateralTrackOffsetM(z: number): number {
  const t = Math.max(0, Math.min(1, (15.8 - z) / 5.2));
  return 2.9 + t * 2.6;
}

function offsetLngLatRight(
  lon: number,
  lat: number,
  headingDeg: number,
  meters: number,
): [number, number] {
  const rightRad = ((headingDeg + 90) * Math.PI) / 180;
  const dLat = (meters * Math.cos(rightRad)) / 110540;
  const dLon =
    (meters * Math.sin(rightRad)) /
    (111320 * Math.cos((lat * Math.PI) / 180));
  return [lon + dLon, lat + dLat];
}

const FOLLOW_MIN_ZOOM = 12.5;
const FOLLOW_MAX_ZOOM = 18.5;
function clampFollowZoom(z: number): number {
  return Math.max(FOLLOW_MIN_ZOOM, Math.min(FOLLOW_MAX_ZOOM, z));
}

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  return (current + diff * alpha + 360) % 360;
}

function formatEasternDate(date = new Date()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date);
}

type ThemePref = "auto" | "day" | "night";

function resolveEasternTheme(pref: ThemePref): "day" | "night" {
  if (pref === "day" || pref === "night") return pref;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
    const mins = (Number(parts.hour || 12) % 24) * 60 + Number(parts.minute || 0);
    // Day: 6:30 AM (390) to 6:00 PM (1080)
    return mins >= 390 && mins < 1080 ? "day" : "night";
  } catch {
    return "day";
  }
}

const DEFAULT_CAMERA = {
  center: [-77.028, 38.894] as [number, number],
  zoom: 13.35,
  pitch: 56,
  bearing: -16,
};

export default function MetroApp() {
  const mapNode = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const networkRef = useRef<Network | null>(null);
  const simRef = useRef<Simulator | null>(null);
  const trainsRef = useRef<ViewTrain[]>([]);
  const modeRef = useRef<Mode>("simulated");
  const selectedRef = useRef<string | null>(null);
  const rideRef = useRef(false);
  const filtersRef = useRef<Record<LineCode, boolean>>({
    RD: true,
    OR: true,
    SV: true,
    BL: true,
    YL: true,
    GR: true,
  });
  const meshesRef = useRef<Map<string, THREE.Group[]>>(new Map());
  const cumCache = useRef<Map<LineCode, number[]>>(new Map());
  const sceneRef = useRef<THREE.Scene | null>(null);
  const liveMotion = useRef<Map<string, LiveMotionState>>(new Map());
  const carBearingsRef = useRef<Map<string, number>>(new Map());
  const rideCamRef = useRef<{ lon: number; lat: number; bearing: number; pitch: number; zoom: number; id: string | null }>({
    lon: DEFAULT_CAMERA.center[0],
    lat: DEFAULT_CAMERA.center[1],
    bearing: DEFAULT_CAMERA.bearing,
    pitch: 64,
    zoom: 15.8,
    id: null,
  });
  const [followAngle, setFollowAngle] = useState<"side" | "chase" | "top">("side");
  // User-controlled zoom while following a train (wheel / pinch / zoom buttons never break follow)
  const followZoomRef = useRef<number | null>(null);
  const followKeyRef = useRef<string | null>(null);
  const followAngleAppliedRef = useRef<number>(0);
  const followAngleRef = useRef<"side" | "chase" | "top">("side");
  useEffect(() => {
    followAngleRef.current = followAngle;
  }, [followAngle]);
  // Mobile follow sheet: compact by default, "Stops" toggle expands the upcoming-stops list.
  const [followStopsOpen, setFollowStopsOpen] = useState(false);
  // Padding currently applied to the follow camera (lerped toward the measured chrome).
  const followPadRef = useRef<{ top: number; bottom: number; left: number; right: number }>({
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  });
  const followPadActiveRef = useRef(false);

  const [ready, setReady] = useState(false);
  const [clock, setClock] = useState("");
  const [dateStr, setDateStr] = useState("");
  const [mode, setMode] = useState<Mode>("simulated");
  const [age, setAge] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rideAlong, setRideAlong] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(filtersRef.current);
  const [tick, setTick] = useState(0);
  const [stationFocus, setStationFocus] = useState<Station | null>(null);
  const [zoom, setZoom] = useState(DEFAULT_CAMERA.zoom);
  const [is3D, setIs3D] = useState(true);
  const [mobileCompact, setMobileCompact] = useState(false);
  const [hudOpen, setHudOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"metro" | "compare" | "tolls">("metro");
  const viewModeRef = useRef<"metro" | "compare" | "tolls">("metro");
  const [pinnedCodes, setPinnedCodes] = useState<string[]>([]);
  const [leaveBufferMin, setLeaveBufferMin] = useState<number>(8);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [pinnedPredictions, setPinnedPredictions] = useState<Record<string, Prediction[]>>({});
  const [stationPredictions, setStationPredictions] = useState<Prediction[]>([]);
  const [stationInfo, setStationInfo] = useState<StationInfoPayload | null>(null);
  const [cameraPreset, setCameraPreset] = useState<"top" | "3d" | "low">("3d");
  const [orbiting, setOrbiting] = useState(false);
  const orbitRef = useRef(false);
  const [toast, setToast] = useState<string | null>(null);
  const pendingDeepLinkRef = useRef<{ train?: string; station?: string } | null>(null);
  const [tollsData, setTollsData] = useState<TollsPayload | null>(null);
  const [commuteData, setCommuteData] = useState<CommutePayload | null>(null);
  const [commuteLoading, setCommuteLoading] = useState(false);
  const [commuteError, setCommuteError] = useState<string | null>(null);
  const [fromInput, setFromInput] = useState("Fairfax, VA");
  const [toInput, setToInput] = useState("Downtown DC");
  const [savedPlaces, setSavedPlaces] = useState<SavedPlacesStore>(emptySavedPlaces);
  const [commuteReversed, setCommuteReversed] = useState(false);
  const [pinnedOrigin, setPinnedOrigin] = useState<SelectedAddress | null>(null);
  const [pinnedDest, setPinnedDest] = useState<SelectedAddress | null>(null);
  const abMarkersRef = useRef<{ from?: maplibregl.Marker; to?: maplibregl.Marker }>({});
  const [dirGroup, setDirGroup] = useState<"eb-nb" | "wb-sb">("eb-nb");
  const [tollHistory, setTollHistory] = useState<Record<string, TollSnapshot[]>>({});
  const [trafficData, setTrafficData] = useState<TrafficPayload | null>(null);
  const [showCameras, setShowCameras] = useState(false);
  const [showIncidents, setShowIncidents] = useState(true);
  const [selectedCamera, setSelectedCamera] = useState<TrafficCamera | null>(null);
  const [selectedIncident, setSelectedIncident] = useState<TrafficIncident | null>(null);
  const [camRefreshKey, setCamRefreshKey] = useState<number>(() => Date.now());
  const [alerts, setAlerts] = useState<ServiceAlert[]>([]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [themePref, setThemePref] = useState<ThemePref>("auto");
  const [resolvedTheme, setResolvedTheme] = useState<"day" | "night">(() => resolveEasternTheme("auto"));
  const resolvedThemeRef = useRef<"day" | "night">(resolvedTheme);
  const [error, setError] = useState<string | null>(null);

  // Read ?theme=day|night|auto on mount & default mobile Tolls to compact drawer
  useEffect(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const t = sp.get("theme");
      if (t === "night" || t === "day" || t === "auto") {
        setThemePref(t);
        const resolved = resolveEasternTheme(t);
        resolvedThemeRef.current = resolved;
        setResolvedTheme(resolved);
      }
      if (window.innerWidth <= 680 && sp.get("mode") === "tolls") {
        setMobileCompact(true);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const update = () => {
      const r = resolveEasternTheme(themePref);
      resolvedThemeRef.current = r;
      setResolvedTheme(r);
    };
    update();
    if (themePref !== "auto") return;
    const id = window.setInterval(update, 60_000);
    return () => window.clearInterval(id);
  }, [themePref]);

  // Apply Day/Night 3D theme in-place without tearing down WebGL
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    applyMapTheme(map, resolvedTheme);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, resolvedTheme]);

  const network = networkRef.current;
  const selected = trainsRef.current.find((t) => t.id === selectedId) || null;

  function getCum(line: Network["lines"][LineCode]): number[] {
    let cum = cumCache.current.get(line.code);
    if (!cum) {
      cum = cumulative(line.display);
      cumCache.current.set(line.code, cum);
    }
    return cum;
  }

  const results = useMemo(() => {
    const net = networkRef.current;
    if (!net || query.trim().length < 1) return [];
    const rawQ = query.trim();
    const q = rawQ.toLowerCase();
    const numQ = q.replace(/^#/, "").trim();
    const trainQueryPriority = rawQ.startsWith("#") || /^\d+$/.test(numQ);

    const trainHits = trainsRef.current
      .filter((t) => {
        const tn = (t.trainNumber || "").toLowerCase();
        const id = t.id.toLowerCase();
        const lineName = LINE_META[t.line].name.toLowerCase();
        if (rawQ === "#") return Boolean(t.trainNumber);
        if (numQ && tn && (tn === numQ || tn.includes(numQ))) return true;
        if (numQ && /^d+$/.test(numQ) && id === numQ) return true;
        if (tn && `${lineName} #${tn}`.includes(q)) return true;
        if (tn && `${lineName} ${tn}`.includes(q)) return true;
        return false;
      })
      .slice(0, 5)
      .map((t) => ({
        kind: "train" as const,
        label: `${LINE_META[t.line].name}${t.trainNumber ? ` #${t.trainNumber}` : ""}`,
        train: t,
      }));

    const stations = net.stations
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) || s.code.toLowerCase() === q,
      )
      .slice(0, 6)
      .map((s) => ({ kind: "station" as const, label: s.name, station: s }));
    const seen = new Set(
      stations.map((item) => item.station.code + item.label.toLowerCase()),
    );
    const hoods = net.neighborhoods
      .filter((n) => n.name.toLowerCase().includes(q))
      .slice(0, 4)
      .map((n) => ({
        kind: "hood" as const,
        label: n.name,
        station: net.stations.find((s) => s.code === n.station)!,
      }))
      .filter((item) => {
        if (!item.station) return false;
        const key = item.station.code + item.label.toLowerCase();
        const stationKey =
          item.station.code + item.station.name.toLowerCase();
        if (
          seen.has(key) ||
          item.label.toLowerCase() === item.station.name.toLowerCase()
        )
          return false;
        seen.add(key);
        seen.add(stationKey);
        return true;
      });
    return (trainQueryPriority
      ? [...trainHits, ...stations, ...hoods]
      : [...stations, ...trainHits, ...hoods]
    ).slice(0, 8);
  }, [query, ready, tick]);

  useEffect(() => {
    const updateClock = () => {
      setClock(formatEasternClock());
      setDateStr(formatEasternDate());
    };
    updateClock();
    const id = window.setInterval(() => {
      updateClock();
      setAge((n) => n + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "Escape") {
        setQuery("");
        setSelectedId(null);
        setStationFocus(null);
        setInfoOpen(false);
        searchInputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    filtersRef.current = filters;
    const map = mapRef.current;
    if (!map || !map.getLayer("tracks-RD")) return;
    const activeCount = LINE_ORDER.filter((c) => filters[c]).length;
    const accentOpacity = activeCount < LINE_ORDER.length ? 0.92 : 0.52;
    for (const code of LINE_ORDER) {
      const vis = filters[code] ? "visible" : "none";
      for (const prefix of [
        "tracks-outer-",
        "tracks-bed-",
        "tracks-rail-l-",
        "tracks-rail-r-",
        "tracks-",
      ]) {
        const lid = prefix + code;
        if (map.getLayer(lid)) map.setLayoutProperty(lid, "visibility", vis);
      }
      if (map.getLayer("tracks-" + code)) {
        map.setPaintProperty("tracks-" + code, "line-opacity", accentOpacity);
      }
    }
  }, [filters]);

  useEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    rideRef.current = rideAlong;
  }, [rideAlong]);
  useEffect(() => {
    if (!rideAlong) setFollowStopsOpen(false);
  }, [rideAlong]);

  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    orbitRef.current = orbiting;
  }, [orbiting]);

  // Load persisted pinned stations & leave buffer + parse shareable deep-link query params
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const savedPins = JSON.parse(window.localStorage.getItem("metro-live-pinned-stations") || "[]");
      if (Array.isArray(savedPins)) {
        setPinnedCodes(savedPins.filter((s): s is string => typeof s === "string").slice(0, 2));
      }
      const savedBuf = Number(window.localStorage.getItem("metro-live-leave-buffer"));
      if ([5, 8, 10, 15].includes(savedBuf)) setLeaveBufferMin(savedBuf);
    } catch {
      // ignore storage errors
    }

    const params = new URLSearchParams(window.location.search);
    const modeParam = params.get("mode");
    const themeParam = params.get("theme");
    const trainParam = params.get("train");
    const stationParam = params.get("station");
    const fromParam = params.get("from");
    const toParam = params.get("to");

    if (themeParam === "day" || themeParam === "night") {
      setThemePref(themeParam);
    }
    if (fromParam) setFromInput(fromParam);
    if (toParam) setToInput(toParam);
    if (modeParam === "compare" || modeParam === "tolls" || modeParam === "metro") {
      setViewMode(modeParam);
      if (modeParam !== "metro") setHudOpen(true);
    }
    if (trainParam || stationParam) {
      pendingDeepLinkRef.current = {
        train: trainParam || undefined,
        station: stationParam ? stationParam.toUpperCase() : undefined,
      };
    }
  }, []);

  // Apply pending station/train deep-link once network & trains are ready
  useEffect(() => {
    const pending = pendingDeepLinkRef.current;
    if (!pending || !ready || !network) return;
    if (pending.station) {
      const st = network.stations.find((s) => s.code.toUpperCase() === pending.station);
      if (st) {
        setStationFocus(st);
        setSelectedId(null);
        flyTo(st.lon, st.lat, true);
        pendingDeepLinkRef.current = null;
        return;
      }
    }
    if (pending.train && trainsRef.current.length > 0) {
      const tr = trainsRef.current.find(
        (t) => t.id === pending.train || t.trainNumber === pending.train,
      );
      if (tr) {
        setSelectedId(tr.id);
        setStationFocus(null);
        setRideAlong(true);
        flyTo(tr.lon, tr.lat, true);
        pendingDeepLinkRef.current = null;
      }
    }
  }, [ready, network, tick]);

  // Poll live predictions for pinned stations every 20s
  useEffect(() => {
    if (pinnedCodes.length === 0) return;
    let alive = true;
    const loadPinned = async () => {
      const entries = await Promise.all(
        pinnedCodes.map(async (code) => {
          try {
            const res = await fetch(`/api/predictions?station=${encodeURIComponent(code)}`, { cache: "no-store" });
            if (!res.ok) return [code, [] as Prediction[]] as const;
            const data = (await res.json()) as { predictions?: Prediction[] };
            return [code, data.predictions || []] as const;
          } catch {
            return [code, [] as Prediction[]] as const;
          }
        })
      );
      if (!alive) return;
      setPinnedPredictions((prev) => {
        const next = { ...prev };
        for (const [code, preds] of entries) next[code] = preds;
        return next;
      });
    };
    loadPinned();
    const id = window.setInterval(loadPinned, 20_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [pinnedCodes]);

  // Fetch live station predictions + elevator/escalator outages + parking info when a station is selected
  useEffect(() => {
    if (!stationFocus) {
      setStationPredictions([]);
      setStationInfo(null);
      return;
    }
    let alive = true;
    const code = stationFocus.code;
    Promise.all([
      fetch(`/api/predictions?station=${encodeURIComponent(code)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/station-info?station=${encodeURIComponent(code)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]).then(([predJson, infoJson]) => {
      if (!alive) return;
      setStationPredictions((predJson as { predictions?: Prediction[] } | null)?.predictions || []);
      setStationInfo((infoJson as StationInfoPayload | null) || null);
    });
    return () => {
      alive = false;
    };
  }, [stationFocus]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem("metro-live-toll-history-v1");
      if (saved) setTollHistory(JSON.parse(saved));
    } catch {
      // ignore storage errors
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "tolls") {
      setViewMode("tolls");
      const toParam = params.get("to");
      const fromParam = params.get("from");
      if (fromParam) setFromInput(fromParam);
      if (toParam) setToInput(toParam);
    }
  }, []);

  async function fetchTolls() {
    try {
      const r = await fetch("/api/tolls", { cache: "no-store" });
      if (!r.ok) return;
      const data = (await r.json()) as TollsPayload;
      setTollsData(data);
      const now = Date.now();
      setTollHistory((prev) => {
        const next = { ...prev };
        for (const c of data.corridors) {
          for (const [dg, dir] of [
            ["eb-nb", c.ebOrNb],
            ["wb-sb", c.wbOrSb],
          ] as const) {
            if (dir.headlinePrice === null) continue;
            const k = `${c.id}:${dg}`;
            const arr = [...(next[k] || [])];
            const last = arr[arr.length - 1];
            if (!last || now - last.ts >= 45_000 || last.price !== dir.headlinePrice) {
              arr.push({ ts: now, price: dir.headlinePrice });
              next[k] = arr.slice(-30);
            }
          }
        }
        try {
          window.localStorage.setItem("metro-live-toll-history-v1", JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    } catch {
      // keep previous data
    }
  }

  async function fetchCommute(
    fromVal?: string,
    toVal?: string,
    coords?: { fromLat?: number; fromLon?: number; toLat?: number; toLon?: number }
  ) {
    const f = (fromVal ?? fromInput).trim() || "Fairfax, VA";
    const t = (toVal ?? toInput).trim() || "Downtown DC";
    setCommuteLoading(true);
    setCommuteError(null);
    try {
      const qs = new URLSearchParams({ from: f, to: t });
      if (coords?.fromLat !== undefined && coords?.fromLon !== undefined) {
        qs.set("fromLat", String(coords.fromLat));
        qs.set("fromLon", String(coords.fromLon));
      }
      if (coords?.toLat !== undefined && coords?.toLon !== undefined) {
        qs.set("toLat", String(coords.toLat));
        qs.set("toLon", String(coords.toLon));
      }
      const r = await fetch(`/api/commute?${qs.toString()}`, { cache: "no-store" });
      const json = await r.json();
      if (!r.ok) {
        setCommuteError(json.error || "Could not calculate commute");
        return;
      }
      const data = json as CommutePayload;
      setCommuteData(data);
      // Record route-level live toll snapshot
      if (data.express.totalToll !== null) {
        const routeKey = `route:${f.toLowerCase()}->${t.toLowerCase()}`;
        const now = Date.now();
        setTollHistory((prev) => {
          const arr = [...(prev[routeKey] || [])];
          const last = arr[arr.length - 1];
          if (!last || now - last.ts >= 45_000 || last.price !== data.express.totalToll) {
            arr.push({ ts: now, price: data.express.totalToll! });
          }
          const next = { ...prev, [routeKey]: arr.slice(-30) };
          try {
            window.localStorage.setItem("metro-live-toll-history-v1", JSON.stringify(next));
          } catch {
            // ignore
          }
          return next;
        });
      }
      // Auto-select direction group matching the route
      const firstSeg = data.express.segments[0];
      if (firstSeg) {
        setDirGroup(firstSeg.direction === "EB" || firstSeg.direction === "NB" ? "eb-nb" : "wb-sb");
      }
      // Smoothly frame the route on map if in tolls mode
      const map = mapRef.current;
      if (map && (viewModeRef.current === "tolls" || viewModeRef.current === "compare") && data.routeCoords.length >= 2) {
        let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
        for (const [lon, lat] of data.routeCoords) {
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
        const isDesktop = window.innerWidth > 680;
        map.fitBounds(
          [[minLon, minLat], [maxLon, maxLat]],
          {
            padding: isDesktop
              ? { top: 70, bottom: 90, left: 370, right: 70 }
              : { top: Math.round(window.innerHeight * 0.56), bottom: 86, left: 28, right: 28 },
            pitch: 42,
            maxZoom: 12.6,
            duration: 950,
          }
        );
      }
    } catch {
      setCommuteError("Network error while checking commute");
    } finally {
      setCommuteLoading(false);
    }
  }

  function handleUpdateSavedPlaces(next: SavedPlacesStore) {
    setSavedPlaces(next);
    saveSavedPlaces(next);
  }

  function panToPins(origin: SelectedAddress | null, dest: SelectedAddress | null) {
    const map = mapRef.current;
    if (!map) return;
    const isDesktop = window.innerWidth > 680;
    if (origin && dest) {
      const minLon = Math.min(origin.lon, dest.lon);
      const maxLon = Math.max(origin.lon, dest.lon);
      const minLat = Math.min(origin.lat, dest.lat);
      const maxLat = Math.max(origin.lat, dest.lat);
      map.fitBounds(
        [[minLon, minLat], [maxLon, maxLat]],
        {
          padding: isDesktop
            ? { top: 115, bottom: 90, left: hudOpen ? 385 : 80, right: 80 }
            : { top: 130, bottom: hudOpen ? Math.round(window.innerHeight * 0.56) : 95, left: 36, right: 36 },
          pitch: 42,
          maxZoom: 13.4,
          duration: 850,
        }
      );
    } else {
      const pt = origin || dest;
      if (pt) {
        map.easeTo({
          center: [pt.lon, pt.lat],
          zoom: Math.max(map.getZoom(), 13.2),
          pitch: 45,
          duration: 750,
          essential: true,
        });
      }
    }
  }

  function handlePickOriginPin(addr: SelectedAddress) {
    setPinnedOrigin(addr);
    panToPins(addr, pinnedDest || (commuteData?.to ? { label: commuteData.to.label, lat: commuteData.to.lat, lon: commuteData.to.lon } : null));
  }

  function handlePickDestPin(addr: SelectedAddress) {
    setPinnedDest(addr);
    panToPins(pinnedOrigin || (commuteData?.from ? { label: commuteData.from.label, lat: commuteData.from.lat, lon: commuteData.from.lon } : null), addr);
  }

  function runSavedCommute(store: SavedPlacesStore, destId: string, reversed: boolean, fitMap: boolean) {
    const dest = store.destinations.find((d) => d.id === destId) || store.destinations[0];
    if (!store.home || !dest) return;
    const fromPlace: SelectedAddress = reversed
      ? { label: dest.label, lat: dest.lat, lon: dest.lon }
      : { label: store.home.label, lat: store.home.lat, lon: store.home.lon };
    const toPlace: SelectedAddress = reversed
      ? { label: store.home.label, lat: store.home.lat, lon: store.home.lon }
      : { label: dest.label, lat: dest.lat, lon: dest.lon };
    setFromInput(fromPlace.label);
    setToInput(toPlace.label);
    setPinnedOrigin(fromPlace);
    setPinnedDest(toPlace);
    if (fitMap) {
      panToPins(fromPlace, toPlace);
    }
    void fetchCommute(fromPlace.label, toPlace.label, {
      fromLat: fromPlace.lat,
      fromLon: fromPlace.lon,
      toLat: toPlace.lat,
      toLon: toPlace.lon,
    });
  }

  function handleSelectSavedDest(destId: string) {
    const next: SavedPlacesStore = { ...savedPlaces, activeDestId: destId };
    handleUpdateSavedPlaces(next);
    runSavedCommute(next, destId, commuteReversed, viewModeRef.current !== "metro");
  }

  function handleToggleQuickGlanceReverse() {
    const nextRev = !commuteReversed;
    setCommuteReversed(nextRev);
    const activeId = savedPlaces.activeDestId || savedPlaces.destinations[0]?.id;
    if (activeId) {
      runSavedCommute(savedPlaces, activeId, nextRev, viewModeRef.current !== "metro");
    }
  }

  // Load saved places on mount and auto-fetch the active saved commute silently (keeps 3D map untouched!)
  useEffect(() => {
    const loaded = loadSavedPlaces();
    setSavedPlaces(loaded);
    if (loaded.home && loaded.destinations.length > 0) {
      const activeId = loaded.activeDestId || loaded.destinations[0].id;
      runSavedCommute(loaded, activeId, false, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync exact A (Origin/Home) and B (Destination) markers on the 3D map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const showPins = viewMode === "compare" || viewMode === "tolls";
    const fromPt = showPins
      ? pinnedOrigin || (commuteData?.from ? { label: commuteData.from.label, lat: commuteData.from.lat, lon: commuteData.from.lon } : null)
      : null;
    const toPt = showPins
      ? pinnedDest || (commuteData?.to ? { label: commuteData.to.label, lat: commuteData.to.lat, lon: commuteData.to.lon } : null)
      : null;

    const upsertMarker = (key: "from" | "to", pt: SelectedAddress | null) => {
      const existing = abMarkersRef.current[key];
      if (!pt) {
        if (existing) {
          existing.remove();
          abMarkersRef.current[key] = undefined;
        }
        return;
      }
      const badgeLetter = key === "from" ? "A" : "B";
      const shortTxt = pt.label.split(",")[0].slice(0, 24);
      if (existing) {
        existing.setLngLat([pt.lon, pt.lat]);
        const lbl = existing.getElement().querySelector(".ab-pin-lbl");
        if (lbl) lbl.textContent = shortTxt;
        return;
      }
      const el = document.createElement("div");
      el.className = "commute-ab-pin " + key;
      el.innerHTML = `<span class="ab-pin-dot">${badgeLetter}</span><span class="ab-pin-lbl"></span>`;
      const lbl = el.querySelector(".ab-pin-lbl");
      if (lbl) lbl.textContent = shortTxt;
      const m = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([pt.lon, pt.lat])
        .addTo(map);
      abMarkersRef.current[key] = m;
    };

    upsertMarker("from", fromPt);
    upsertMarker("to", toPt);
  }, [ready, viewMode, pinnedOrigin, pinnedDest, commuteData]);

  async function fetchTraffic() {
    try {
      const r = await fetch("/api/traffic", { cache: "no-store" });
      if (!r.ok) return;
      const data = (await r.json()) as TrafficPayload;
      setTrafficData(data);
    } catch {
      // keep previous traffic data
    }
  }

  function focusCorridor(corridorId: CorridorId) {
    const map = mapRef.current;
    const corr = tollsData?.corridors.find((c) => c.id === corridorId);
    if (!map || !corr || corr.coordinates.length < 2) return;
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const [lon, lat] of corr.coordinates) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    const isDesktop = window.innerWidth > 680;
    map.fitBounds(
      [[minLon, minLat], [maxLon, maxLat]],
      {
        padding: isDesktop
          ? { top: 75, bottom: 95, left: 375, right: 75 }
          : { top: 110, bottom: 95, left: 28, right: 28 },
        pitch: 44,
        maxZoom: 12.8,
        duration: 950,
      }
    );
  }

  useEffect(() => {
    if (viewMode !== "tolls" && viewMode !== "compare") {
      setSelectedCamera(null);
      setSelectedIncident(null);
      return;
    }
    if (viewMode === "tolls") {
      setSelectedId(null);
      setStationFocus(null);
      setRideAlong(false);
    }
    fetchTolls();
    fetchTraffic();
    fetchCommute(fromInput, toInput, {
      fromLat: pinnedOrigin?.lat,
      fromLon: pinnedOrigin?.lon,
      toLat: pinnedDest?.lat,
      toLon: pinnedDest?.lon,
    });
    const id = window.setInterval(() => {
      fetchTolls();
      fetchTraffic();
    }, 60_000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  // Sync MapLibre toll corridor & commute route layers whenever mode/tolls/commute/dirGroup changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const isTolls = viewMode === "tolls" || viewMode === "compare";
    const tollLayerIds = [
      "toll-corridors-glow",
      "toll-corridors-casing",
      "toll-corridors-core",
      "commute-route-glow",
      "commute-route-line",
      "commute-endpoints-dot",
    ];
    for (const lid of tollLayerIds) {
      if (map.getLayer(lid)) {
        map.setLayoutProperty(lid, "visibility", isTolls ? "visible" : "none");
      }
    }
    // Gently dim Metro tracks in Tolls mode so Express corridors pop
    for (const code of LINE_ORDER) {
      if (map.getLayer("tracks-" + code)) {
        map.setPaintProperty("tracks-" + code, "line-opacity", isTolls ? 0.18 : 0.52);
      }
    }

    const corrSrc = map.getSource("toll-corridors") as maplibregl.GeoJSONSource | undefined;
    if (corrSrc && tollsData) {
      const activeIds = new Set(commuteData?.express.segments.map((s) => s.corridorId) || []);
      corrSrc.setData({
        type: "FeatureCollection",
        features: tollsData.corridors.map((c) => {
          const d = dirGroup === "eb-nb" ? c.ebOrNb : c.wbOrSb;
          return {
            type: "Feature" as const,
            properties: {
              id: c.id,
              color: heatColor(d.headlinePrice, d.status),
              active: activeIds.has(c.id) ? 1 : 0,
            },
            geometry: {
              type: "LineString" as const,
              coordinates: c.coordinates,
            },
          };
        }),
      });
    }

    const routeSrc = map.getSource("commute-route") as maplibregl.GeoJSONSource | undefined;
    if (routeSrc) {
      const feats: Array<{ type: "Feature"; properties: Record<string, unknown>; geometry: { type: "LineString"; coordinates: [number, number][] } }> = [];
      if (commuteData?.routeCoords?.length) {
        feats.push({
          type: "Feature",
          properties: { kind: "drive" },
          geometry: { type: "LineString", coordinates: commuteData.routeCoords },
        });
      }
      if (viewMode === "compare" && commuteData?.metro?.metroPractical !== false && commuteData?.metro?.accessCoords?.length) {
        feats.push({
          type: "Feature",
          properties: { kind: "access" },
          geometry: { type: "LineString", coordinates: commuteData.metro.accessCoords },
        });
      }
      if (viewMode === "compare" && commuteData?.metro?.metroPractical !== false && commuteData?.metro?.egressCoords?.length) {
        feats.push({
          type: "Feature",
          properties: { kind: "egress" },
          geometry: { type: "LineString", coordinates: commuteData.metro.egressCoords },
        });
      }
      routeSrc.setData({ type: "FeatureCollection", features: feats });
    }

    const epSrc = map.getSource("commute-endpoints") as maplibregl.GeoJSONSource | undefined;
    if (epSrc) {
      epSrc.setData({
        type: "FeatureCollection",
        features: commuteData
          ? [
              {
                type: "Feature",
                properties: { color: "#10b981", kind: "from" },
                geometry: { type: "Point", coordinates: [commuteData.from.lon, commuteData.from.lat] },
              },
              {
                type: "Feature",
                properties: { color: "#38bdf8", kind: "to" },
                geometry: { type: "Point", coordinates: [commuteData.to.lon, commuteData.to.lat] },
              },
              ...(viewMode === "compare" && commuteData.metro?.originStation
                ? [
                    {
                      type: "Feature" as const,
                      properties: { color: "#f59e0b", kind: "orig-station" },
                      geometry: {
                        type: "Point" as const,
                        coordinates: [commuteData.metro.originStation.lon, commuteData.metro.originStation.lat],
                      },
                    },
                    {
                      type: "Feature" as const,
                      properties: { color: "#a855f7", kind: "dest-station" },
                      geometry: {
                        type: "Point" as const,
                        coordinates: [commuteData.metro.destStation.lon, commuteData.metro.destStation.lat],
                      },
                    },
                  ]
                : []),
            ]
          : [],
      });
    }
  }, [ready, viewMode, tollsData, commuteData, dirGroup]);

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    let last = performance.now();
    let uiClock = 0;
    let markerClock = 1;

    async function boot() {
      const response = await fetch("/data/network.json");
      if (!response.ok) throw new Error("network data missing");
      const net = (await response.json()) as Network;
      if (cancelled || !mapNode.current) return;
      for (const code of Object.keys(net.lines) as LineCode[]) {
        const line = net.lines[code];
        line.display = despikePath(line.display);
        const cum = cumulative(line.display);
        cumCache.current.set(code, cum);
        line.length_m = cum.at(-1) ?? line.length_m;
      }
      networkRef.current = net;
      void refreshLive();
      const sim = new Simulator(net);
      simRef.current = sim;
      trainsRef.current = sim.trains.map((t) => ({
        ...t,
        source: "simulated" as const,
      }));

      const map = new maplibregl.Map({
        container: mapNode.current,
        style: "https://tiles.openfreemap.org/styles/positron",
        center: DEFAULT_CAMERA.center,
        zoom: DEFAULT_CAMERA.zoom,
        pitch: DEFAULT_CAMERA.pitch,
        bearing: DEFAULT_CAMERA.bearing,
        maxPitch: 68,
        attributionControl: false,
      });
      mapRef.current = map;
      (window as unknown as { __metroMap?: MapLibreMap }).__metroMap = map;
      map.addControl(
        new maplibregl.AttributionControl({ compact: true }),
        "bottom-right",
      );

      map.on("load", () => {
        if (cancelled) return;
        styleBase(map);
        addTracks(map, net);
        addStations(map, net);
        addTollLayers(map);
        addTrainLayer(map);
        setReady(true);
        setTick((n) => n + 1);
      });

      map.on("zoom", (ev) => {
        setZoom(map.getZoom());
        // User-driven zoom while following: remember it so follow ticks keep it.
        if (rideRef.current && (ev as { originalEvent?: unknown }).originalEvent) {
          followZoomRef.current = clampFollowZoom(map.getZoom());
        }
      });
      map.on("zoomend", () => {
        if (rideRef.current && followZoomRef.current !== null) {
          followZoomRef.current = clampFollowZoom(map.getZoom());
        }
      });
      map.on("pitch", () => setIs3D(map.getPitch() > 10));
      map.on("dragstart", (ev) => {
        if (ev.originalEvent && rideRef.current) setRideAlong(false);
      });
      map.on("rotatestart", (ev) => {
        if (ev.originalEvent && rideRef.current) setRideAlong(false);
      });
      map.on("dragstart", () => {
        if (orbitRef.current) setOrbiting(false);
      });
      map.on("click", (event) => {
        const hit = pickTrain(map, event.point.x, event.point.y);
        if (hit) {
          setOrbiting(false);
          setSelectedId(hit.id);
          setStationFocus(null);
          setRideAlong(true);
          return;
        }
        const stHit = pickStation(map, event.point.x, event.point.y);
        if (stHit) {
          setOrbiting(false);
          setStationFocus(stHit);
          setSelectedId(null);
          setRideAlong(false);
        }
      });

      const loop = (now: number) => {
        // Clamp dt <= 0.05s so background tab switches never cause visual jumps
        const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
        last = now;
        stepTrains(dt);
        syncMeshes(dt);
        markerClock += dt;
        if (markerClock >= 1 / 20) {
          markerClock = 0;
          syncMarkers();
        }
        map.triggerRepaint();
        if (orbitRef.current && !rideRef.current && mapRef.current) {
          mapRef.current.setBearing((mapRef.current.getBearing() + dt * 11) % 360);
        }
        if (rideRef.current && selectedRef.current && mapRef.current) {
          const train = trainsRef.current.find(
            (t) => t.id === selectedRef.current,
          );
          if (train) {
            const cam = rideCamRef.current;
            const angleMode = followAngleRef.current;
            // Side = cinematic 3/4 profile offset 60 deg off travel heading, low ~64 deg pitch, close zoom
            const targetBearing =
              angleMode === "side"
                ? (train.bearing + 60) % 360
                : angleMode === "chase"
                ? train.bearing
                : 0;
            const targetPitch = angleMode === "side" ? 64 : angleMode === "chase" ? 60 : 14;
            const initialZoom = angleMode === "side" ? 16.2 : angleMode === "chase" ? 16.2 : 15.2;
            // Subtle forward lead (~30m) in side/chase mode so the train glides cleanly through frame
            const leadM = angleMode === "top" ? 0 : 28;
            const rad = (train.bearing * Math.PI) / 180;
            const targetLat = train.lat + (Math.cos(rad) * leadM) / 111320;
            const targetLon = train.lon + (Math.sin(rad) * leadM) / (111320 * Math.cos((train.lat * Math.PI) / 180));

            const alpha = 1 - Math.exp(-dt * 4.2);
            const m = mapRef.current;
            // Starting to follow, switching train, or tapping Side/Chase/Top -> comfortable initial zoom.
            const followKey = train.id + ":" + angleMode + ":" + followAngleAppliedRef.current;
            const freshFollow = followKeyRef.current !== followKey || followZoomRef.current === null;
            if (freshFollow) {
              followKeyRef.current = followKey;
              followZoomRef.current = initialZoom;
            }
            if (cam.id !== train.id || freshFollow) {
              cam.lon = targetLon;
              cam.lat = targetLat;
              cam.bearing = targetBearing;
              cam.pitch = targetPitch;
              cam.id = train.id;
            } else {
              cam.lon += (targetLon - cam.lon) * alpha;
              cam.lat += (targetLat - cam.lat) * alpha;
              cam.bearing = lerpAngle(cam.bearing, targetBearing, alpha);
              cam.pitch += (targetPitch - cam.pitch) * alpha;
            }
            // Frame the train in the middle of the *visible* map (between top chrome and bottom sheet/dock).
            const targetPad = measureFollowPadding();
            const pad = followPadRef.current;
            const padAlpha = freshFollow ? 1 : 1 - Math.exp(-dt * 7);
            pad.top += (targetPad.top - pad.top) * padAlpha;
            pad.bottom += (targetPad.bottom - pad.bottom) * padAlpha;
            pad.left += (targetPad.left - pad.left) * padAlpha;
            pad.right += (targetPad.right - pad.right) * padAlpha;
            const snap = (v: number, t: number) => (Math.abs(v - t) < 0.5 ? t : Math.round(v * 10) / 10);
            pad.top = snap(pad.top, targetPad.top);
            pad.bottom = snap(pad.bottom, targetPad.bottom);
            pad.left = snap(pad.left, targetPad.left);
            pad.right = snap(pad.right, targetPad.right);
            followPadActiveRef.current = true;
            // Never interrupt an in-progress user zoom (wheel/pinch/buttons); jumpTo() would call stop().
            if (m.isZooming() && !freshFollow) {
              followZoomRef.current = clampFollowZoom(m.getZoom());
            } else {
              const opts: {
                center: [number, number];
                bearing: number;
                pitch: number;
                zoom?: number;
                padding: { top: number; bottom: number; left: number; right: number };
              } = {
                center: [cam.lon, cam.lat],
                bearing: cam.bearing,
                pitch: cam.pitch,
                padding: { top: pad.top, bottom: pad.bottom, left: pad.left, right: pad.right },
              };
              // Keep whatever zoom the user chose; only apply it when it differs (e.g. fresh follow / clamp).
              const wantZoom = followZoomRef.current ?? initialZoom;
              if (Math.abs(m.getZoom() - wantZoom) > 0.001) opts.zoom = wantZoom;
              m.jumpTo(opts);
            }
          }
        } else {
          rideCamRef.current.id = null;
          followKeyRef.current = null;
          followZoomRef.current = null;
          // Follow ended: release the follow padding once the user isn't interacting,
          // so later views (desktop, whole line, city) frame normally again.
          const m = mapRef.current;
          if (followPadActiveRef.current && m && !m.isMoving() && !m.isZooming()) {
            followPadActiveRef.current = false;
            followPadRef.current = { top: 0, bottom: 0, left: 0, right: 0 };
            const cur = m.getPadding();
            if (cur.top || cur.bottom || cur.left || cur.right) {
              m.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 350, essential: true });
            }
          }
        }
        uiClock += dt;
        if (uiClock > 0.12) {
          uiClock = 0;
          setTick((n) => n + 1);
        }
        frame = requestAnimationFrame(loop);
      };
      frame = requestAnimationFrame(loop);
    }

    boot().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : "Failed to start map");
    });

    // Poll every 5 seconds for crisp, low-latency live WMATA updates
    const poll = window.setInterval(() => {
      void refreshLive();
    }, 5000);

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.clearInterval(poll);
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshLive() {
    try {
      const response = await fetch("/api/live", { cache: "no-store" });
      const payload = (await response.json()) as LivePayload;
      setAge(0);
      if (Array.isArray(payload.alerts)) {
        setAlerts(payload.alerts);
      }
      const net = networkRef.current;
      if (!net) return;
      if (payload.mode === "live" && payload.trains.length) {
        modeRef.current = "live";
        setMode("live");
        const now = performance.now();
        const prevMap = liveMotion.current;
        const nextMap = new Map<string, LiveMotionState>();

        for (const train of payload.trains) {
          const line = net.lines[train.line];
          if (!line) continue;
          const cum = getCum(line);
          const snap = nearestDistOnPath(line.display, cum, train.lon, train.lat);
          if (snap.meters > 1200) continue;

          const newDist = snap.dist;
          const prev = prevMap.get(train.id);
          const nearestStationDist = line.marks.reduce(
            (minD, m) => Math.min(minD, Math.abs(m.dist_m - newDist)),
            Infinity,
          );

          if (prev && prev.line === train.line) {
            // Handle terminus turnaround or major jump cleanly
            if (Math.abs(newDist - prev.dist) > 1500) {
              nextMap.set(train.id, {
                dist: newDist,
                speed: 12,
                cruiseSpeed: 14.5,
                targetDist: newDist,
                lastTargetDist: newDist,
                lastMovedAt: now,
                lastPingAt: now,
                dwelling: false,
                line: train.line,
                direction: train.direction,
                destination: train.destination,
                cars: train.cars,
                trainNumber: train.trainNumber,
                serviceType: train.serviceType,
              });
              continue;
            }

            const reportedMove =
              (newDist - prev.lastTargetDist) * train.direction;
            const elapsedSec = Math.max(1, (now - prev.lastMovedAt) / 1000);
            let cruiseSpeed = prev.cruiseSpeed;
            let lastTargetDist = prev.lastTargetDist;
            let lastMovedAt = prev.lastMovedAt;
            let dwelling = prev.dwelling;
            let targetDist = prev.targetDist;

            if (reportedMove > 15) {
              const measuredSpeed = Math.max(
                8,
                Math.min(26, reportedMove / elapsedSec),
              );
              cruiseSpeed = cruiseSpeed * 0.55 + measuredSpeed * 0.45;
              lastTargetDist = newDist;
              lastMovedAt = now;
              dwelling = false;
              targetDist = newDist;
            } else {
              // Ignore small backward circuit noise; only advance targetDist forward
              if ((newDist - targetDist) * train.direction > 0) {
                targetDist = newDist;
              }
              if (now - lastMovedAt >= 12000 && nearestStationDist < 120) {
                dwelling = true;
              }
            }

            nextMap.set(train.id, {
              dist: prev.dist,
              speed: prev.speed,
              cruiseSpeed,
              targetDist,
              lastTargetDist,
              lastMovedAt,
              lastPingAt: now,
              dwelling,
              line: train.line,
              direction: train.direction,
              destination: train.destination,
              cars: train.cars,
              trainNumber: train.trainNumber,
              serviceType: train.serviceType,
            });
          } else {
            nextMap.set(train.id, {
              dist: newDist,
              speed: 13.5,
              cruiseSpeed: 14.5,
              targetDist: newDist,
              lastTargetDist: newDist,
              lastMovedAt: now,
              lastPingAt: now,
              dwelling: false,
              line: train.line,
              direction: train.direction,
              destination: train.destination,
              cars: train.cars,
              trainNumber: train.trainNumber,
              serviceType: train.serviceType,
            });
          }
        }
        liveMotion.current = nextMap;
      } else {
        modeRef.current = "simulated";
        setMode("simulated");
        liveMotion.current = new Map();
      }
    } catch {
      modeRef.current = "simulated";
      setMode("simulated");
    }
  }

  function stepTrains(dt: number) {
    const sim = simRef.current;
    const net = networkRef.current;
    if (!sim || !net) return;
    if (modeRef.current === "simulated" || liveMotion.current.size === 0) {
      sim.step(dt);
      trainsRef.current = sim.trains.map((t) => ({
        ...t,
        source: "simulated" as const,
      }));
      return;
    }

    const stations = new Map(net.stations.map((s) => [s.code, s.name]));
    const nextTrains: ViewTrain[] = [];

    for (const [id, st] of liveMotion.current) {
      const line = net.lines[st.line];
      const cum = getCum(line);
      const dir = st.direction;
      const leadError = (st.targetDist - st.dist) * dir;

      if (st.dwelling) {
        // Smoothly decelerate to 0 m/s at station platform — never creep backward
        st.speed += (0 - st.speed) * Math.min(1, dt * 2.5);
        if (st.speed < 0.08) st.speed = 0;
      } else {
        let desiredSpeed: number;
        if (leadError > 0) {
          // Gently speed up to catch up to latest WMATA report over ~4.5s
          desiredSpeed = Math.max(
            10,
            Math.min(30, st.cruiseSpeed + leadError / 4.5),
          );
        } else if (leadError > -220) {
          // Smooth forward dead-reckoning between 5s polls
          const factor = Math.max(0.35, Math.min(1.0, 1 + leadError / 320));
          desiredSpeed = st.cruiseSpeed * factor;
        } else {
          // Far ahead of last ping: ease down gently toward 0 while waiting for next ping (never reverse!)
          desiredSpeed = 0;
        }
        st.speed += (desiredSpeed - st.speed) * Math.min(1, dt * 2.2);
      }

      st.dist = Math.max(
        0,
        Math.min(line.length_m, st.dist + dir * st.speed * dt),
      );

      // Smooth chord tangent over +-5m so bearing never twitches on polyline vertices
      const sample = samplePath(line.display, cum, st.dist);
      const back = samplePath(line.display, cum, Math.max(0, st.dist - 5));
      const fwd = samplePath(
        line.display,
        cum,
        Math.min(line.length_m, st.dist + 5),
      );
      const chordBearing = geoBearing([back.lon, back.lat], [fwd.lon, fwd.lat]);
      const heading = dir === 1 ? chordBearing : (chordBearing + 180) % 360;

      const mark =
        dir === 1
          ? line.marks.find((m) => m.dist_m > st.dist + 8) ||
            line.marks[line.marks.length - 1]
          : [...line.marks].reverse().find((m) => m.dist_m < st.dist - 8) ||
            line.marks[0];

      const isBoarding =
        st.dwelling || (st.speed < 2.5 && Math.abs(mark.dist_m - st.dist) < 55);

      nextTrains.push({
        id,
        trainNumber: st.trainNumber,
        serviceType: st.serviceType,
        line: st.line,
        direction: dir,
        dist: st.dist,
        speed: st.speed,
        dwell: st.dwelling ? 1 : 0,
        status: isBoarding ? "Boarding" : "Moving",
        destination: st.destination,
        cars: st.cars,
        nextCode: mark.code,
        nextName: stations.get(mark.code) || mark.code,
        nextDistM: Math.abs(mark.dist_m - st.dist),
        lon: sample.lon,
        lat: sample.lat,
        bearing: heading,
        source: "live",
      });
    }
    trainsRef.current = nextTrains;
  }

  function applyMapTheme(map: MapLibreMap, theme: "day" | "night") {
    const style = map.getStyle();
    const layers = style?.layers || [];
    const isNight = theme === "night";

    const safePaint = (id: string, prop: string, val: unknown) => {
      try {
        map.setPaintProperty(id, prop, val);
      } catch {
        // ignore unsupported property
      }
    };

    const safeLayout = (id: string, prop: string, val: unknown) => {
      try {
        map.setLayoutProperty(id, prop, val);
      } catch {
        // ignore
      }
    };

    let firstSymbolId: string | undefined;

    for (const layer of layers) {
      const id = layer.id.toLowerCase();
      if (
        id.startsWith("tracks-") ||
        id.startsWith("toll-") ||
        id.startsWith("commute-") ||
        id.startsWith("station") ||
        id === "buildings-3d" ||
        id === "live-trains-markers"
      ) {
        continue;
      }

      const srcLayer =
        "source-layer" in layer && typeof layer["source-layer"] === "string"
          ? layer["source-layer"].toLowerCase()
          : "";

      if (layer.type === "background") {
        safePaint(layer.id, "background-color", isNight ? "#0b111c" : "#8d959e");
        continue;
      }

      if (layer.type === "fill") {
        if (srcLayer === "water" || id.includes("water")) {
          safePaint(layer.id, "fill-color", isNight ? "#071629" : "#6b8197");
          safePaint(layer.id, "fill-opacity", 1);
        } else if (
          srcLayer === "park" ||
          id.includes("park") ||
          id.includes("wood") ||
          id.includes("grass") ||
          id.includes("forest") ||
          id.includes("green")
        ) {
          safePaint(layer.id, "fill-color", isNight ? "#0d1a1a" : "#809089");
          safePaint(layer.id, "fill-opacity", isNight ? 0.85 : 0.72);
        } else if (srcLayer === "building" || id.includes("building")) {
          safePaint(layer.id, "fill-color", isNight ? "#121c2c" : "#858d96");
          safePaint(layer.id, "fill-outline-color", isNight ? "#1b2940" : "#7b838c");
          safePaint(layer.id, "fill-opacity", isNight ? 0.8 : 0.65);
        } else if (srcLayer === "aeroway" || id.includes("aeroway")) {
          safePaint(layer.id, "fill-color", isNight ? "#141f30" : "#97a0a9");
        } else {
          safePaint(layer.id, "fill-color", isNight ? "#0d1421" : "#89919a");
          safePaint(layer.id, "fill-opacity", isNight ? 0.7 : 0.55);
        }
        continue;
      }

      if (layer.type === "line") {
        if (
          id.includes("rail") ||
          id.includes("transit") ||
          id.includes("subway") ||
          id.includes("tram") ||
          id.includes("ferry")
        ) {
          safeLayout(layer.id, "visibility", "none");
        } else if (srcLayer === "waterway" || id.includes("water")) {
          safePaint(layer.id, "line-color", isNight ? "#081c33" : "#6b8197");
        } else if (srcLayer === "boundary" || id.includes("boundary")) {
          safePaint(layer.id, "line-color", isNight ? "#243550" : "#727b85");
          safePaint(layer.id, "line-opacity", isNight ? 0.45 : 0.35);
        } else if (id.includes("casing")) {
          safePaint(layer.id, "line-color", isNight ? "#111b2c" : "#7a828b");
          safePaint(layer.id, "line-opacity", isNight ? 0.5 : 0.4);
        } else if (
          id.includes("motorway") ||
          id.includes("trunk") ||
          id.includes("primary")
        ) {
          safePaint(layer.id, "line-color", isNight ? "#24344d" : "#b0b8c1");
          safePaint(layer.id, "line-opacity", isNight ? 0.9 : 0.85);
        } else {
          safePaint(layer.id, "line-color", isNight ? "#1a263a" : "#a2aab3");
          safePaint(layer.id, "line-opacity", isNight ? 0.75 : 0.7);
        }
        continue;
      }

      if (layer.type === "symbol") {
        if (
          id.includes("poi") ||
          id.includes("shield") ||
          id.includes("highway") ||
          id.includes("aeroway") ||
          id.includes("airport") ||
          id.includes("housenumber") ||
          id.includes("rail") ||
          id.includes("transit") ||
          id.includes("station") ||
          id.includes("ferry") ||
          srcLayer === "poi"
        ) {
          safeLayout(layer.id, "visibility", "none");
          continue;
        }

        if (!firstSymbolId) firstSymbolId = layer.id;

        if (srcLayer === "transportation_name" || id.includes("road")) {
          try {
            map.setLayerZoomRange(layer.id, 15.1, 24);
          } catch {
            // ignore
          }
          safePaint(layer.id, "text-color", isNight ? "#8ca2bf" : "#363e47");
          safePaint(
            layer.id,
            "text-halo-color",
            isNight ? "rgba(9, 14, 24, 0.9)" : "rgba(178, 186, 195, 0.85)",
          );
          safePaint(layer.id, "text-halo-width", 1.3);
        } else if (srcLayer === "water_name" || id.includes("water")) {
          safePaint(layer.id, "text-color", isNight ? "#4f77a3" : "#c3d2e0");
          safePaint(
            layer.id,
            "text-halo-color",
            isNight ? "rgba(5, 16, 32, 0.8)" : "rgba(74, 96, 118, 0.55)",
          );
          safePaint(layer.id, "text-halo-width", 1.2);
          safePaint(layer.id, "text-opacity", 0.78);
        } else {
          safePaint(layer.id, "text-color", isNight ? "#d5e3f5" : "#eef2f6");
          safePaint(
            layer.id,
            "text-halo-color",
            isNight ? "rgba(7, 12, 22, 0.88)" : "rgba(30, 36, 44, 0.65)",
          );
          safePaint(layer.id, "text-halo-width", 1.5);
          safePaint(layer.id, "text-opacity", isNight ? 0.86 : 0.82);
        }
      }
    }

    map.setLight(
      isNight
        ? {
            anchor: "viewport",
            color: "#6b93d6",
            intensity: 0.36,
            position: [1.35, 210, 34],
          }
        : {
            anchor: "viewport",
            color: "#f2f6fb",
            intensity: 0.44,
            position: [1.35, 210, 38],
          },
    );

    const bldgColorExpr = isNight
      ? [
          "interpolate",
          ["linear"],
          ["coalesce", ["get", "render_height"], 10],
          0,
          "#141e30",
          25,
          "#1a273e",
          65,
          "#243656",
        ]
      : [
          "interpolate",
          ["linear"],
          ["coalesce", ["get", "render_height"], 10],
          0,
          "#8f97a0",
          25,
          "#99a1aa",
          65,
          "#a6aeb8",
        ];

    if (map.getLayer("buildings-3d")) {
      safePaint("buildings-3d", "fill-extrusion-color", bldgColorExpr);
      safePaint("buildings-3d", "fill-extrusion-opacity", isNight ? 0.92 : 0.9);
    } else if (map.getSource("openmaptiles")) {
      map.addLayer(
        {
          id: "buildings-3d",
          type: "fill-extrusion",
          source: "openmaptiles",
          "source-layer": "building",
          minzoom: 11.2,
          filter: ["!=", ["get", "hide_3d"], true],
          paint: {
            "fill-extrusion-color": bldgColorExpr as unknown as string,
            "fill-extrusion-height": [
              "interpolate",
              ["linear"],
              ["zoom"],
              11.2,
              0,
              13.8,
              ["coalesce", ["get", "render_height"], 10],
            ],
            "fill-extrusion-base": [
              "coalesce",
              ["get", "render_min_height"],
              0,
            ],
            "fill-extrusion-opacity": isNight ? 0.92 : 0.9,
            "fill-extrusion-vertical-gradient": true,
          },
        },
        firstSymbolId,
      );
    }

    // Enhance neon glow on Express Lanes and Metro tracks in Night mode
    if (map.getLayer("toll-corridors-glow")) {
      safePaint("toll-corridors-glow", "line-blur", isNight ? 13 : 9);
      safePaint(
        "toll-corridors-glow",
        "line-opacity",
        isNight ? ["case", ["==", ["get", "active"], 1], 0.82, 0.56] : ["case", ["==", ["get", "active"], 1], 0.56, 0.34],
      );
    }
    if (map.getLayer("toll-corridors-casing")) {
      safePaint("toll-corridors-casing", "line-color", isNight ? "#070b12" : "#11161e");
    }
  }

  function styleBase(map: MapLibreMap) {
    applyMapTheme(map, resolvedThemeRef.current);
  }

  /**
   * Subwaze-style dark charcoal track trenches with crisp obsidian borders,
   * parallel thin white rail lines inside the trench, and a refined line-colored center stripe.
   */
  function addTracks(map: MapLibreMap, net: Network) {
    for (const code of LINE_ORDER) {
      const line = net.lines[code];
      map.addSource("line-" + code, {
        type: "geojson",
        data: {
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: line.display },
        },
      });
    }

    // 1. Dark obsidian trench border
    for (const code of LINE_ORDER) {
      map.addLayer({
        id: "tracks-outer-" + code,
        type: "line",
        source: "line-" + code,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#191d23",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            5.5,
            13.5,
            13.0,
            16.5,
            25.0,
          ],
          "line-opacity": 0.94,
        },
      });
    }

    // 2. Dark charcoal track trench interior
    for (const code of LINE_ORDER) {
      map.addLayer({
        id: "tracks-bed-" + code,
        type: "line",
        source: "line-" + code,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#343a43",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            3.8,
            13.5,
            10.2,
            16.5,
            20.5,
          ],
          "line-opacity": 0.98,
        },
      });
    }

    // 3. Parallel thin white rail lines (left & right inside the dark trench, Subwaze closeup signature!)
    for (const code of LINE_ORDER) {
      map.addLayer({
        id: "tracks-rail-l-" + code,
        type: "line",
        source: "line-" + code,
        minzoom: 12.2,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "rgba(241, 245, 249, 0.58)",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.2,
            0.55,
            14.5,
            1.05,
            16.5,
            1.5,
          ],
          "line-offset": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.2,
            -1.8,
            14.5,
            -3.6,
            16.5,
            -5.6,
          ],
        },
      });
      map.addLayer({
        id: "tracks-rail-r-" + code,
        type: "line",
        source: "line-" + code,
        minzoom: 12.2,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "rgba(241, 245, 249, 0.58)",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.2,
            0.55,
            14.5,
            1.05,
            16.5,
            1.5,
          ],
          "line-offset": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.2,
            1.8,
            14.5,
            3.6,
            16.5,
            5.6,
          ],
        },
      });
    }

    // 4. Subtle line-colored center accent stripe (clear line identity without washing out trains)
    for (const code of LINE_ORDER) {
      map.addLayer({
        id: "tracks-" + code,
        type: "line",
        source: "line-" + code,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": VIVID_LINE_COLOR[code],
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            1.4,
            13.5,
            1.9,
            16.5,
            2.4,
          ],
          "line-opacity": 0.52,
        },
      });
    }
  }

  function addStations(map: MapLibreMap, net: Network) {
    map.addSource("stations", {
      type: "geojson",
      data: {
        type: "FeatureCollection",
        features: net.stations.map((station) => ({
          type: "Feature",
          properties: {
            name: station.name,
            code: station.code,
            hub: station.lineCodes.length >= 2 ? 1 : 0,
          },
          geometry: { type: "Point", coordinates: [station.lon, station.lat] },
        })),
      },
    });
    map.addLayer({
      id: "station-dots",
      type: "circle",
      source: "stations",
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          10,
          2.2,
          13.5,
          3.8,
          16.5,
          5.6,
        ],
        "circle-color": "#f8fafc",
        "circle-stroke-color": "#1c2026",
        "circle-stroke-width": 1.6,
      },
    });
  }

  function addTollLayers(map: MapLibreMap) {
    if (map.getSource("toll-corridors")) return;
    map.addSource("toll-corridors", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addSource("commute-route", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addSource("commute-endpoints", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });

    map.addLayer({
      id: "toll-corridors-glow",
      type: "line",
      source: "toll-corridors",
      layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 14, 13, 24],
        "line-opacity": ["case", ["==", ["get", "active"], 1], 0.56, 0.34],
        "line-blur": 9,
      },
    });
    map.addLayer({
      id: "toll-corridors-casing",
      type: "line",
      source: "toll-corridors",
      layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
      paint: {
        "line-color": "#11161e",
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 6.5, 13, 10.5],
        "line-opacity": 0.9,
      },
    });
    map.addLayer({
      id: "toll-corridors-core",
      type: "line",
      source: "toll-corridors",
      layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 13, 6.8],
        "line-opacity": 0.98,
      },
    });
    map.addLayer({
      id: "commute-route-glow",
      type: "line",
      source: "commute-route",
      layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
      paint: {
        "line-color": "#38bdf8",
        "line-width": 8,
        "line-opacity": 0.25,
        "line-blur": 4,
      },
    });
    map.addLayer({
      id: "commute-route-line",
      type: "line",
      source: "commute-route",
      layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
      paint: {
        "line-color": "#e0f2fe",
        "line-width": 2.6,
        "line-dasharray": [2.2, 1.8],
        "line-opacity": 0.92,
      },
    });
    map.addLayer({
      id: "commute-endpoints-dot",
      type: "circle",
      source: "commute-endpoints",
      layout: { visibility: "none" },
      paint: {
        "circle-radius": 7.5,
        "circle-color": ["get", "color"],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2.5,
      },
    });
  }

  function addTrainMarkers(map: MapLibreMap) {
    if (map.getSource("live-trains-markers")) return;
    map.addSource("live-trains-markers", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    const fade: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      9,
      1,
      13.1,
      0.92,
      13.9,
      0,
    ];
    map.addLayer({
      id: "live-trains-halo",
      type: "circle",
      source: "live-trains-markers",
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          9,
          8.5,
          12.5,
          12,
          13.9,
          13,
        ],
        "circle-color": ["get", "color"],
        "circle-opacity": [
          "interpolate",
          ["linear"],
          ["zoom"],
          9,
          0.38,
          13.1,
          0.28,
          13.9,
          0,
        ],
        "circle-blur": 0.45,
        "circle-pitch-alignment": "viewport",
      },
    });
    map.addLayer({
      id: "live-trains-dot",
      type: "circle",
      source: "live-trains-markers",
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          9,
          5.2,
          12.5,
          6.8,
          13.9,
          7.2,
        ],
        "circle-color": ["get", "color"],
        "circle-stroke-color": "#f8fafc",
        "circle-stroke-width": 1.6,
        "circle-stroke-opacity": fade,
        "circle-opacity": fade,
        "circle-pitch-alignment": "viewport",
      },
    });
  }

  function syncMarkers() {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("live-trains-markers") as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!source) return;
    const z = map.getZoom();
    const latOff = lateralTrackOffsetM(z);
    source.setData({
      type: "FeatureCollection",
      features: trainsRef.current
        .filter((t) => filtersRef.current[t.line])
        .map((t) => {
          const [lon, lat] = offsetLngLatRight(t.lon, t.lat, t.bearing, latOff);
          return {
            type: "Feature" as const,
            properties: {
              id: t.id,
              line: t.line,
              color: VIVID_LINE_COLOR[t.line],
            },
            geometry: { type: "Point" as const, coordinates: [lon, lat] },
          };
        }),
    });
  }

  function addTrainLayer(map: MapLibreMap) {
    addTrainMarkers(map);
    const scene = new THREE.Scene();
    sceneRef.current = scene;
    scene.add(new THREE.AmbientLight(0xf1f5f9, 0.78));
    const sun = new THREE.DirectionalLight(0xffffff, 0.85);
    sun.position.set(50, 90, 40);
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0xcbd5e1, 0.35);
    rim.position.set(-40, 30, -30);
    scene.add(rim);

    const camera = new THREE.Camera();
    let renderer: THREE.WebGLRenderer | null = null;

    const layer: maplibregl.CustomLayerInterface = {
      id: "trains-3d",
      type: "custom",
      renderingMode: "3d",
      onAdd(_map, gl) {
        renderer = new THREE.WebGLRenderer({
          canvas: map.getCanvas(),
          context: gl,
          antialias: true,
        });
        renderer.autoClear = false;
      },
      render(_gl, args) {
        if (!renderer) return;
        const originMerc = MercatorCoordinate.fromLngLat(ORIGIN_LNG_LAT, 0);
        const meterScale = originMerc.meterInMercatorCoordinateUnits();
        const mapMatrix = new THREE.Matrix4().fromArray(
          args.defaultProjectionData.mainMatrix as unknown as number[],
        );
        const localTransform = new THREE.Matrix4()
          .makeTranslation(originMerc.x, originMerc.y, originMerc.z || 0)
          .scale(new THREE.Vector3(meterScale, -meterScale, meterScale));
        camera.projectionMatrix = mapMatrix.multiply(localTransform);
        renderer.resetState();
        renderer.render(scene, camera);
      },
    };
    map.addLayer(layer);
  }

  function syncMeshes(dt: number) {
    const scene = sceneRef.current;
    const net = networkRef.current;
    if (!scene || !net) return;
    const seen = new Set<string>();
    const z = mapRef.current?.getZoom() ?? DEFAULT_CAMERA.zoom;
    const factor = trainScaleFactor(z);
    const wBoost = trainWidthBoost(z);
    const latOff = lateralTrackOffsetM(z);
    const originMerc = MercatorCoordinate.fromLngLat(ORIGIN_LNG_LAT, 0);
    const meterScale = originMerc.meterInMercatorCoordinateUnits();
    const rotAlpha = 1 - Math.exp(-dt * 8.0);

    for (const train of trainsRef.current) {
      if (!filtersRef.current[train.line]) continue;
      const line = net.lines[train.line];
      if (!line) continue;
      const carCount = Math.max(2, Math.min(8, Math.round(train.cars || DEFAULT_CAR_COUNT)));
      const meshKey = train.id + ":" + train.line + ":" + carCount;
      seen.add(meshKey);
      let cars = meshesRef.current.get(meshKey);
      if (!cars) {
        cars = [];
        for (let i = 0; i < carCount; i++) {
          const kind =
            carCount === 1
              ? "single"
              : i === 0
                ? "front"
                : i === carCount - 1
                  ? "rear"
                  : "middle";
          const car = makeCar(train.line, kind);
          cars.push(car);
          scene.add(car);
        }
        meshesRef.current.set(meshKey, cars);
      }
      const cum = getCum(line);
      const total = cum[cum.length - 1] || line.length_m;
      const spacing = (CAR_LEN + CAR_GAP) * factor;
      // Sit the railcars directly on the rails (tiny lift avoids z-fighting with the ground).
      const altM = TRAIN_RAIL_ALT_M;

      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        const carDist = Math.max(
          0,
          Math.min(total, train.dist - train.direction * i * spacing),
        );
        const sample = samplePath(line.display, cum, carDist);
        // Wider +-15m chord tangent + exponential angle smoothing eliminates polyline vertex twitching
        const pBack = samplePath(line.display, cum, Math.max(0, carDist - 15));
        const pFwd = samplePath(
          line.display,
          cum,
          Math.min(total, carDist + 15),
        );
        const segBearing = geoBearing(
          [pBack.lon, pBack.lat],
          [pFwd.lon, pFwd.lat],
        );
        const targetHeading =
          train.direction === 1 ? segBearing : (segBearing + 180) % 360;

        const carKey = meshKey + ":" + i;
        const prevHeading = carBearingsRef.current.get(carKey);
        const heading =
          prevHeading === undefined
            ? targetHeading
            : lerpAngle(prevHeading, targetHeading, rotAlpha);
        carBearingsRef.current.set(carKey, heading);

        const [offLon, offLat] = offsetLngLatRight(
          sample.lon,
          sample.lat,
          heading,
          latOff,
        );
        const carMerc = MercatorCoordinate.fromLngLat([offLon, offLat], altM);
        const dx = (carMerc.x - originMerc.x) / meterScale;
        const dy = -(carMerc.y - originMerc.y) / meterScale;
        const dz = (carMerc.z - (originMerc.z || 0)) / meterScale;

        car.position.set(dx, dy, dz);
        car.scale.set(factor * wBoost, factor, factor * wBoost);
        car.rotation.set(0, 0, -(heading * Math.PI) / 180);
        car.visible = true;
      }
    }
    for (const [key, cars] of meshesRef.current) {
      if (!seen.has(key)) {
        for (const car of cars) scene.remove(car);
        meshesRef.current.delete(key);
        for (let i = 0; i < cars.length; i++) {
          carBearingsRef.current.delete(key + ":" + i);
        }
      }
    }
  }

  function pickTrain(map: MapLibreMap, x: number, y: number): ViewTrain | null {
    let best: ViewTrain | null = null;
    let bestD = 28;
    const latOff = lateralTrackOffsetM(map.getZoom());
    for (const train of trainsRef.current) {
      if (!filtersRef.current[train.line]) continue;
      const lineNet = network?.lines[train.line];
      let anchorLon = train.lon;
      let anchorLat = train.lat;
      if (lineNet) {
        const cum = getCum(lineNet);
        const noseDist = Math.max(
          0,
          Math.min(
            lineNet.length_m,
            train.dist + train.direction * (CAR_LEN * 0.65 * trainScaleFactor(zoom) + 16),
          ),
        );
        const nose = samplePath(lineNet.display, cum, noseDist);
        anchorLon = nose.lon;
        anchorLat = nose.lat;
      }
      const [lon, lat] = offsetLngLatRight(
        anchorLon,
        anchorLat,
        train.bearing,
        latOff,
      );
      const p = map.project([lon, lat]);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) {
        bestD = d;
        best = train;
      }
    }
    return best;
  }

  function pickStation(map: MapLibreMap, x: number, y: number): Station | null {
    const net = networkRef.current;
    if (!net) return null;
    let best: Station | null = null;
    let bestD = 18;
    for (const st of net.stations) {
      const p = map.project([st.lon, st.lat]);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) {
        bestD = d;
        best = st;
      }
    }
    return best;
  }

  /**
   * Camera padding that puts the followed train in the center of the open map area:
   * below the top bar (+ following pill) and above the bottom dock / train detail sheet.
   * Only applies on phones/tablets where the detail card is a bottom sheet (<= 680px).
   */
  function measureFollowPadding(): { top: number; bottom: number; left: number; right: number } {
    const zero = { top: 0, bottom: 0, left: 0, right: 0 };
    if (typeof window === "undefined" || window.innerWidth > 680) return zero;
    const mapEl = mapRef.current?.getContainer();
    const mapRect = mapEl ? mapEl.getBoundingClientRect() : null;
    const mapTop = mapRect ? mapRect.top : 0;
    const H = mapRect ? mapRect.height : window.innerHeight;
    const W = mapRect ? mapRect.width : window.innerWidth;
    const visible = (el: Element | null): DOMRect | null => {
      if (!el) return null;
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return null;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? r : null;
    };
    let topEdge = 0;
    for (const sel of [".top-float-bar", ".following-pill"]) {
      const r = visible(document.querySelector(sel));
      if (r) topEdge = Math.max(topEdge, r.bottom - mapTop);
    }
    let bottomEdge = H;
    const dock = visible(document.querySelector(".bottom-dock"));
    if (dock) bottomEdge = Math.min(bottomEdge, dock.top - mapTop);
    const card = visible(document.querySelector(".detail-card"));
    // Only count the detail card when it is a bottom sheet (spans the width, sits in the lower part).
    if (card && card.width > W * 0.6 && card.top - mapTop > H * 0.3) {
      bottomEdge = Math.min(bottomEdge, card.top - mapTop);
    }
    const gap = 10;
    let top = Math.max(0, topEdge + gap);
    let bottom = Math.max(0, H - bottomEdge + gap);
    // Keep a sane visible band even if chrome is huge.
    const maxTotal = H - 120;
    if (top + bottom > maxTotal && top + bottom > 0) {
      const k = maxTotal / (top + bottom);
      top *= k;
      bottom *= k;
    }
    return { top: Math.round(top), bottom: Math.round(bottom), left: 0, right: 0 };
  }

  function flyTo(lon: number, lat: number, close = false) {
    mapRef.current?.easeTo({
      center: [lon, lat],
      zoom: close ? 15.6 : 13.4,
      pitch: close ? 58 : 54,
      duration: 1200,
      essential: true,
    });
  }

  function resetCoreView() {
    setRideAlong(false);
    mapRef.current?.easeTo({
      center: DEFAULT_CAMERA.center,
      zoom: DEFAULT_CAMERA.zoom,
      pitch: DEFAULT_CAMERA.pitch,
      bearing: DEFAULT_CAMERA.bearing,
      duration: 1100,
      essential: true,
    });
  }

  function locateMe() {
    if (!navigator.geolocation) {
      resetCoreView();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lon = pos.coords.longitude;
        const lat = pos.coords.latitude;
        const net = networkRef.current;
        if (!net) return;
        let best = net.stations[0];
        let bestD = Infinity;
        for (const station of net.stations) {
          const d = haversine([lon, lat], [station.lon, station.lat]);
          if (d < bestD) {
            bestD = d;
            best = station;
          }
        }
        setStationFocus(best);
        setSelectedId(null);
        flyTo(best.lon, best.lat, true);
      },
      () => resetCoreView(),
    );
  }

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 2400);
  }

  function copyShareLink(paramsObj: Record<string, string>) {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.search = "";
    for (const [k, v] of Object.entries(paramsObj)) {
      if (v) url.searchParams.set(k, v);
    }
    const text = url.toString();
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast("Share link copied!"),
        () => showToast("Link ready in address bar")
      );
    } else {
      showToast("Link ready in address bar");
    }
    window.history.replaceState({}, "", text);
  }

  function togglePinStation(code: string) {
    setPinnedCodes((prev) => {
      let next: string[];
      if (prev.includes(code)) {
        next = prev.filter((c) => c !== code);
        showToast("Station unpinned");
      } else {
        next = [code, ...prev].slice(0, 2);
        showToast("Pinned as home station");
      }
      try {
        window.localStorage.setItem("metro-live-pinned-stations", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }

  function updateLeaveBuffer(min: number) {
    setLeaveBufferMin(min);
    try {
      window.localStorage.setItem("metro-live-leave-buffer", String(min));
    } catch {
      // ignore
    }
  }

  function setTiltPreset(preset: "top" | "3d" | "low") {
    const map = mapRef.current;
    if (!map) return;
    const pitch = preset === "top" ? 0 : preset === "3d" ? 54 : 68;
    map.easeTo({ pitch, duration: 650, essential: true });
    setCameraPreset(preset);
    setIs3D(pitch > 10);
  }

  function rotateBy(deltaDeg: number) {
    const map = mapRef.current;
    if (!map) return;
    setOrbiting(false);
    map.easeTo({ bearing: map.getBearing() + deltaDeg, duration: 550, essential: true });
  }

  function focusCitywide() {
    setRideAlong(false);
    setOrbiting(false);
    mapRef.current?.easeTo({
      center: [-77.08, 38.90],
      zoom: 10.6,
      pitch: 44,
      bearing: -10,
      duration: 1000,
      essential: true,
    });
  }

  function focusNova() {
    setRideAlong(false);
    setOrbiting(false);
    mapRef.current?.easeTo({
      center: [-77.22, 38.885],
      zoom: 11.4,
      pitch: 50,
      bearing: -8,
      duration: 1000,
      essential: true,
    });
  }

  function toggle3D() {
    setTiltPreset(is3D ? "top" : "3d");
  }

  function resetNorth() {
    setOrbiting(false);
    mapRef.current?.easeTo({ bearing: 0, duration: 550 });
  }

  function wholeLine() {
    const train = trainsRef.current.find((t) => t.id === selectedId);
    const net = networkRef.current;
    const map = mapRef.current;
    if (!train || !net || !map) return;
    setRideAlong(false);
    const path = net.lines[train.line].display;
    const bounds = path.reduce(
      (b, coord) => b.extend(coord as [number, number]),
      new maplibregl.LngLatBounds(
        path[0] as [number, number],
        path[0] as [number, number],
      ),
    );
    map.fitBounds(bounds, {
      padding: 70,
      pitch: 42,
      duration: 1200,
      maxZoom: 12.2,
    });
  }

  const visibleTrains = trainsRef.current.filter((t) => filters[t.line]);
  const map = mapRef.current;
  const anyFiltered = LINE_ORDER.some((c) => !filters[c]);

  const approaching =
    stationFocus && network
      ? visibleTrains
          .filter((t) => {
            if (!stationFocus.lineCodes.includes(t.line)) return false;
            if (t.nextCode === stationFocus.code) return true;
            return (
              haversine([t.lon, t.lat], [stationFocus.lon, stationFocus.lat]) <
              1800
            );
          })
          .sort((a, b) => {
            const aNext =
              a.nextCode === stationFocus.code ? a.nextDistM : a.nextDistM + 5000;
            const bNext =
              b.nextCode === stationFocus.code ? b.nextDistM : b.nextDistM + 5000;
            return aNext - bNext;
          })
          .slice(0, 6)
      : [];

  const upcoming =
    selected && simRef.current && selected.source === "simulated"
      ? simRef.current.upcoming(selected)
      : selected && network
        ? network.lines[selected.line].marks
            .filter((m) =>
              selected.direction === 1
                ? m.dist_m >= selected.dist - 4
                : m.dist_m <= selected.dist + 4,
            )
            .sort((a, b) =>
              selected.direction === 1
                ? a.dist_m - b.dist_m
                : b.dist_m - a.dist_m,
            )
            .slice(0, 6)
            .map((m) => ({
              code: m.code,
              name:
                network.stations.find((s) => s.code === m.code)?.name || m.code,
              meters: Math.abs(m.dist_m - selected.dist),
              minutes: Math.max(
                0,
                Math.round(Math.abs(m.dist_m - selected.dist) / 16.5 / 60),
              ),
            }))
        : [];

  // Compute real-time headway gaps (in minutes) between consecutive trains on each line & direction
  const headwayGaps = useMemo(() => {
    const out: Record<LineCode, Array<{ direction: 1 | -1; toward: string; maxGapMin: number }>> = {
      RD: [],
      OR: [],
      SV: [],
      BL: [],
      YL: [],
      GR: [],
    };
    if (!network) return out;
    for (const code of LINE_ORDER) {
      const line = network.lines[code];
      if (!line) continue;
      for (const dir of [1, -1] as const) {
        const lineTrains = trainsRef.current
          .filter((t) => t.line === code && t.direction === dir)
          .sort((a, b) => a.dist - b.dist);
        if (lineTrains.length < 2) continue;
        let maxGapM = 0;
        for (let i = 1; i < lineTrains.length; i++) {
          const gap = lineTrains[i].dist - lineTrains[i - 1].dist;
          if (gap > maxGapM) maxGapM = gap;
        }
        const maxGapMin = Math.round(maxGapM / 16.5 / 60);
        if (maxGapMin >= 12) {
          out[code].push({
            direction: dir,
            toward: dir === 1 ? line.terminals[1] : line.terminals[0],
            maxGapMin,
          });
        }
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network, tick]);

  const pinnedStations = useMemo(() => {
    if (!network) return [];
    return pinnedCodes
      .map((code) => network.stations.find((s) => s.code === code))
      .filter((s): s is Station => Boolean(s));
  }, [network, pinnedCodes]);

  const primaryPinnedChip = useMemo(() => {
    const st = pinnedStations[0];
    if (!st) return null;
    const preds = (pinnedPredictions[st.code] || []).filter((p) => p.minutes !== null);
    const catchable = preds.find((p) => p.minutes !== null && p.minutes >= leaveBufferMin);
    const leaveIn =
      catchable && catchable.minutes !== null ? catchable.minutes - leaveBufferMin : null;
    return {
      station: st,
      leaveIn,
      nextMin: preds[0]?.minutes ?? null,
    };
  }, [pinnedStations, pinnedPredictions, leaveBufferMin]);

  const visibleStationMarkers = useMemo(() => {
    if (!ready || !map || !network || typeof window === "undefined") return [];
    const w = window.innerWidth;
    const h = window.innerHeight;
    const placed: { x: number; y: number }[] = [];
    const minDist = zoom >= 14.4 ? 86 : zoom >= 13.0 ? 115 : 135;
    const maxLabels = zoom >= 14.4 ? 14 : zoom >= 13.0 ? 8 : 6;

    const ordered = [...network.stations].sort(
      (a, b) => b.lineCodes.length - a.lineCodes.length,
    );

    const out: { station: Station; x: number; y: number }[] = [];
    for (const station of ordered) {
      if (out.length >= maxLabels) break;
      const activeCodes = station.lineCodes.filter((c) => filters[c]);
      if (activeCodes.length === 0) continue;
      if (zoom < 13.9 && station.lineCodes.length < 2) continue;

      const p = map.project([station.lon, station.lat]);
      if (p.x < 40 || p.y < 50 || p.x > w - 40 || p.y > h - 85) continue;
      if (w > 680 && p.x < 318 && p.y < 235) continue;
      if (
        placed.some((other) => Math.hypot(other.x - p.x, other.y - p.y) < minDist)
      ) {
        continue;
      }
      placed.push({ x: p.x, y: p.y });
      out.push({ station, x: p.x, y: p.y });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, network, zoom, filters, tick]);

  // Clean Subwaze white next-stop pills at close zoom (>= 14.0) or for selected train, strictly non-overlapping
  const visibleTrainPills = useMemo(() => {
    if (!ready || !map || typeof window === "undefined") return [];
    const w = window.innerWidth;
    const h = window.innerHeight;
    const latOff = lateralTrackOffsetM(zoom);
    const placed: { x: number; y: number }[] = [];
    const out: { train: ViewTrain; x: number; y: number }[] = [];

    const candidates =
      zoom >= 14.0
        ? [...visibleTrains].sort((a, b) =>
            a.id === selectedId ? -1 : b.id === selectedId ? 1 : 0,
          )
        : visibleTrains.filter((t) => t.id === selectedId);

    for (const train of candidates) {
      if (out.length >= 9) break;
      const [lon, lat] = offsetLngLatRight(
        train.lon,
        train.lat,
        train.bearing,
        latOff,
      );
      const p = map.project([lon, lat]);
      if (p.x < 30 || p.y < 40 || p.x > w - 30 || p.y > h - 85) continue;
      if (w > 680 && p.x < 318 && p.y < 235 && train.id !== selectedId) continue;
      if (
        train.id !== selectedId &&
        placed.some((other) => Math.hypot(other.x - p.x, other.y - p.y) < 96)
      ) {
        continue;
      }
      placed.push({ x: p.x, y: p.y });
      out.push({ train, x: p.x, y: p.y });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, zoom, selectedId, filters, tick]);

  const visibleTollPills = useMemo(() => {
    const map = mapRef.current;
    if (!map || !ready || (viewMode !== "tolls" && viewMode !== "compare") || !tollsData) return [];
    const w = map.getCanvas().clientWidth;
    const h = map.getCanvas().clientHeight;
    const leftSafe = w > 680 ? 355 : 24;
    const topSafe = w > 680 ? 52 : mobileCompact ? 116 : Math.round(h * 0.52);
    const placed: Array<{ x: number; y: number }> = [];
    const out: Array<{
      pill: TollsPayload["pills"][number];
      x: number;
      y: number;
    }> = [];
    for (const pill of tollsData.pills) {
      if (pill.directionGroup !== dirGroup) continue;
      const p = map.project([pill.lon, pill.lat]);
      if (p.x < leftSafe || p.x > w - 70 || p.y < topSafe || p.y > h - 88) continue;
      if (placed.some((q) => Math.abs(q.x - p.x) < 126 && Math.abs(q.y - p.y) < 42)) continue;
      placed.push({ x: p.x, y: p.y });
      out.push({ pill, x: p.x, y: p.y });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, viewMode, tollsData, dirGroup, zoom, tick]);

  const affectedLines = useMemo(() => {
    const set = new Set<LineCode>();
    for (const a of alerts) {
      for (const l of a.lines) set.add(l);
    }
    return set;
  }, [alerts]);

  const visibleIncidentPins = useMemo(() => {
    const map = mapRef.current;
    if (!map || !ready || (viewMode !== "tolls" && viewMode !== "compare") || !showIncidents || !trafficData) return [];
    const w = map.getCanvas().clientWidth;
    const h = map.getCanvas().clientHeight;
    const leftSafe = w > 680 ? 355 : 18;
    const topSafe = w > 680 ? 48 : mobileCompact ? 112 : Math.round(h * 0.52);
    const placed: Array<{ x: number; y: number }> = visibleTollPills.map((v) => ({ x: v.x, y: v.y }));
    const out: Array<{ incident: TrafficIncident; x: number; y: number }> = [];
    for (const inc of trafficData.incidents) {
      const p = map.project([inc.lon, inc.lat]);
      if (p.x < leftSafe || p.x > w - 34 || p.y < topSafe || p.y > h - 86) continue;
      if (placed.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 38)) continue;
      placed.push({ x: p.x, y: p.y });
      out.push({ incident: inc, x: p.x, y: p.y });
      if (out.length >= 18) break;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, viewMode, showIncidents, trafficData, visibleTollPills, mobileCompact, zoom, tick]);

  const visibleCameraPins = useMemo(() => {
    const map = mapRef.current;
    if (!map || !ready || (viewMode !== "tolls" && viewMode !== "compare") || !showCameras || !trafficData) return [];
    const w = map.getCanvas().clientWidth;
    const h = map.getCanvas().clientHeight;
    const isMobile = w <= 680;
    const leftSafe = isMobile ? 22 : hudOpen ? 372 : 24;
    const topSafe = isMobile ? 74 : 58;
    const bottomSafe = isMobile ? (hudOpen ? Math.round(h * 0.44) : h - 108) : h - 86;
    const minSpacing = isMobile ? 76 : zoom >= 12.2 ? 56 : zoom >= 10.8 ? 72 : 98;
    const maxPins = isMobile ? 7 : zoom >= 12.2 ? 18 : zoom >= 10.8 ? 12 : 8;
    const placed: Array<{ x: number; y: number }> = [
      ...visibleTollPills.map((v) => ({ x: v.x, y: v.y })),
      ...visibleIncidentPins.map((v) => ({ x: v.x, y: v.y })),
    ];
    const out: Array<{ camera: TrafficCamera; x: number; y: number }> = [];
    for (const cam of trafficData.cameras) {
      const p = map.project([cam.lon, cam.lat]);
      if (p.x < leftSafe || p.x > w - 34 || p.y < topSafe || p.y > bottomSafe) continue;
      const hitsPill = visibleTollPills.some((tp) => Math.abs(tp.x - p.x) < 82 && Math.abs(tp.y - p.y) < 34);
      if (hitsPill) continue;
      if (placed.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < minSpacing)) continue;
      placed.push({ x: p.x, y: p.y });
      out.push({ camera: cam, x: p.x, y: p.y });
      if (out.length >= maxPins) break;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, viewMode, showCameras, trafficData, visibleTollPills, visibleIncidentPins, mobileCompact, hudOpen, zoom, tick]);

  const activeSparkKey = commuteData
    ? `route:${fromInput.trim().toLowerCase()}->${toInput.trim().toLowerCase()}`
    : `i495:${dirGroup}`;
  const activeSparkHistory =
    tollHistory[activeSparkKey]?.length
      ? tollHistory[activeSparkKey]
      : tollHistory[`i495:${dirGroup}`] || [];
  const activeSparkLabel = tollHistory[activeSparkKey]?.length
    ? `Live trend · ${commuteData?.to.label.split(",")[0] || "Route"}`
    : "Live trend · I-495 Express";

  return (
    <div className="map-root">
      <div id="map" ref={mapNode} />

      {/* Minimal Map-First Floating Top Bar */}
      <header className="top-float-bar" aria-label="Bestlane quick bar">
        <button
          type="button"
          className={"float-brand-btn" + (hudOpen ? " active" : "")}
          onClick={() => {
            setHudOpen((o) => !o);
            setMobileCompact(false);
          }}
          title={hudOpen ? "Collapse panel" : "Expand panel"}
        >
          <span className="float-hamburger">{hudOpen ? "✕" : "☰"}</span>
          <span className="hud-brand">
            Bestlane
            <span className="hud-brand-tag">DC</span>
          </span>
        </button>

        <div className="float-mode-pills" role="tablist" aria-label="App mode">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "metro"}
            className={"float-mode-btn" + (viewMode === "metro" ? " active" : "")}
            onClick={() => {
              setViewMode("metro");
              resetCoreView();
            }}
          >
            Metro
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "compare"}
            className={"float-mode-btn" + (viewMode === "compare" ? " active" : "")}
            onClick={() => {
              setViewMode("compare");
              setHudOpen(true);
              setMobileCompact(false);
              mapRef.current?.easeTo({
                center: TOLLS_CAMERA.center,
                zoom: 11.1,
                pitch: 46,
                bearing: -6,
                duration: 950,
                essential: true,
              });
            }}
          >
            Commute
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "tolls"}
            className={"float-mode-btn" + (viewMode === "tolls" ? " active" : "")}
            onClick={() => {
              setViewMode("tolls");
              setHudOpen(true);
              setMobileCompact(false);
              mapRef.current?.easeTo({
                center: TOLLS_CAMERA.center,
                zoom: TOLLS_CAMERA.zoom,
                pitch: TOLLS_CAMERA.pitch,
                bearing: TOLLS_CAMERA.bearing,
                duration: 1000,
                essential: true,
              });
            }}
          >
            Tolls
          </button>
        </div>

        <button
          type="button"
          className="float-icon-pill"
          title="Search station or neighborhood (/)"
          onClick={() => {
            setViewMode("metro");
            setHudOpen(true);
            setMobileCompact(false);
            window.setTimeout(() => searchInputRef.current?.focus(), 60);
          }}
        >
          ⌕ <span className="float-hide-sm">Search</span>
        </button>

        <button
          type="button"
          className={"float-pin-pill" + (pinnedOpen ? " active" : "")}
          onClick={() => setPinnedOpen((v) => !v)}
          title="Pinned home stations & Leave Now mode"
          aria-label="Pinned home stations"
        >
          <span>★</span>
          {primaryPinnedChip ? (
            <span className="float-hide-sm">
              {primaryPinnedChip.station.name.split("/")[0].split("-")[0]}
              {primaryPinnedChip.leaveIn !== null
                ? ` · ${primaryPinnedChip.leaveIn <= 0 ? "Leave now" : `Leave ${primaryPinnedChip.leaveIn}m`}`
                : primaryPinnedChip.nextMin !== null
                ? ` · ${primaryPinnedChip.nextMin}m`
                : ""}
            </span>
          ) : (
            <span className="float-hide-sm">Pin Home</span>
          )}
        </button>

        <button
          type="button"
          className={"float-alert-pill" + (alerts.length > 0 ? " has-alerts" : "")}
          onClick={() => {
            setHudOpen(true);
            setViewMode("metro");
            setAlertsOpen((o) => !o);
          }}
          title="WMATA Service Alerts"
          aria-label={alerts.length > 0 ? `${alerts.length} Service Alerts` : "Service Normal"}
        >
          <span className={alerts.length > 0 ? "alert-dot" : "clear-dot"} />
          <span className="float-hide-sm">
            {alerts.length > 0 ? `${alerts.length} Alert${alerts.length > 1 ? "s" : ""}` : "Normal"}
          </span>
          {alerts.length > 0 && <span className="float-show-sm">{alerts.length}</span>}
        </button>

        <div className="theme-pill float-theme" role="group" aria-label="Map theme">
          {(["auto", "day", "night"] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={"theme-btn" + (themePref === t ? " active" : "")}
              onClick={() => setThemePref(t)}
              title={t === "auto" ? "Auto Day/Night (ET)" : t === "day" ? "Day 3D mode" : "Night 3D mode"}
            >
              {t === "auto" ? "Auto" : t === "day" ? "☀" : "☾"}
            </button>
          ))}
        </div>
      </header>

      {/* Compact Non-Intrusive Quick-Glance Commute Strip */}
      <QuickGlanceStrip
        savedPlaces={savedPlaces}
        commute={commuteData}
        commuteLoading={commuteLoading}
        reversed={commuteReversed}
        hudOpen={hudOpen}
        onSelectDest={handleSelectSavedDest}
        onToggleReverse={handleToggleQuickGlanceReverse}
        onOpenCompare={() => {
          setViewMode("compare");
          setHudOpen(true);
          setMobileCompact(false);
        }}
      />

      {/* Following Train Floating Pill */}
      {selected && rideAlong && (
        <div className="following-pill" role="status">
          <span
            className="mini-badge"
            style={{
              background: VIVID_LINE_COLOR[selected.line],
              color: LINE_META[selected.line].text,
            }}
          >
            {LINE_LETTER[selected.line]}
          </span>
          <span className="following-text">
            Following {LINE_META[selected.line].name}
            {selected.trainNumber ? ` #${selected.trainNumber}` : ""} → {selected.destination}
          </span>
          <button
            type="button"
            className="following-btn"
            onClick={() => copyShareLink({ train: selected.id, mode: "metro" })}
          >
            Share
          </button>
          <button
            type="button"
            className="following-btn stop"
            onClick={() => setRideAlong(false)}
          >
            Stop
          </button>
        </div>
      )}

      {/* Pinned Home Stations Floating Popover */}
      {pinnedOpen && (
        <div className="pinned-popover">
          <PinnedStationsCard
            pinnedStations={pinnedStations}
            predictionsByStation={pinnedPredictions}
            leaveBufferMin={leaveBufferMin}
            onChangeBuffer={updateLeaveBuffer}
            onSelectStation={(st) => {
              setStationFocus(st);
              setSelectedId(null);
              setPinnedOpen(false);
              setViewMode("metro");
              flyTo(st.lon, st.lat, true);
            }}
            onUnpinStation={togglePinStation}
            onQuickPin={togglePinStation}
            onClose={() => setPinnedOpen(false)}
          />
        </div>
      )}

      {/* Collapsible Left HUD Drawer (Collapsed by default on Metro map-first view) */}
      {hudOpen && (
      <aside className={"hud-card drawer-open" + (mobileCompact ? " compact" : "") + (viewMode === "tolls" || viewMode === "compare" ? " tolls-mode" : "")}>
        <div className="hud-drawer-head">
          <span className="hud-drawer-title">
            {viewMode === "compare"
              ? "Commute"
              : viewMode === "tolls"
              ? "Express Lanes & Tolls"
              : "Metrorail Explorer"}
          </span>
          <button
            type="button"
            className="hud-collapse-btn"
            onClick={() => setHudOpen(false)}
            aria-label="Collapse drawer"
            title="Collapse panel to show full map"
          >
            ✕
          </button>
        </div>

        {viewMode === "compare" ? (
          <ComparePanel
            commute={commuteData}
            commuteLoading={commuteLoading}
            commuteError={commuteError}
            traffic={trafficData}
            fromInput={fromInput}
            toInput={toInput}
            savedPlaces={savedPlaces}
            onUpdateSavedPlaces={handleUpdateSavedPlaces}
            onSelectSavedDest={handleSelectSavedDest}
            onFromChange={setFromInput}
            onToChange={setToInput}
            onPickOriginPin={handlePickOriginPin}
            onPickDestPin={handlePickDestPin}
            onSubmitRoute={(f, t, c) => fetchCommute(f, t, c)}
            onSwapRoute={() => {
              const nextF = toInput;
              const nextT = fromInput;
              const prevO = pinnedOrigin;
              const prevD = pinnedDest;
              setFromInput(nextF);
              setToInput(nextT);
              setPinnedOrigin(prevD);
              setPinnedDest(prevO);
              fetchCommute(nextF, nextT, {
                fromLat: prevD?.lat,
                fromLon: prevD?.lon,
                toLat: prevO?.lat,
                toLon: prevO?.lon,
              });
            }}
            onShareCommute={() =>
              copyShareLink({ mode: "compare", from: fromInput, to: toInput })
            }
            onSelectIncident={(inc) => {
              setSelectedIncident(inc);
              setSelectedCamera(null);
              flyTo(inc.lon, inc.lat, true);
            }}
          />
        ) : viewMode === "tolls" ? (
          <div
            className="hud-collapsible"
            style={{ display: mobileCompact ? undefined : "contents" }}
          >
            <TollsPanel
              tolls={tollsData}
              traffic={trafficData}
              dirGroup={dirGroup}
              onDirGroupChange={setDirGroup}
              onFocusCorridor={focusCorridor}
              onSelectIncident={(inc) => {
                setSelectedIncident(inc);
                setSelectedCamera(null);
                flyTo(inc.lon, inc.lat, true);
              }}
            />
          </div>
        ) : (
          <>
        <div className="search-box">
          <svg
            className="search-icon"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="9" cy="9" r="6" />
            <path d="M13.5 13.5L18 18" strokeLinecap="round" />
          </svg>
          <input
            ref={searchInputRef}
            className="search-input"
            placeholder="Station, neighborhood, or train #"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {!query && <span className="search-kbd">/</span>}

          {results.length > 0 && (
            <div className="search-results">
              {results.map((item) =>
                item.kind === "train" ? (
                  <button
                    key={"train-" + item.train.id}
                    className="search-result-btn"
                    onClick={() => {
                      setQuery("");
                      setOrbiting(false);
                      setStationFocus(null);
                      setSelectedId(item.train.id);
                      setRideAlong(true);
                      flyTo(item.train.lon, item.train.lat, true);
                    }}
                  >
                    <span>
                      {item.label}
                      <span className="search-result-sub">
                        · → {item.train.destination} ({item.train.cars}-car)
                      </span>
                    </span>
                    <span className="station-marker-badges">
                      <span
                        className="mini-badge"
                        style={{
                          background: VIVID_LINE_COLOR[item.train.line],
                          color: LINE_META[item.train.line].text,
                        }}
                      >
                        {LINE_LETTER[item.train.line]}
                      </span>
                    </span>
                  </button>
                ) : (
                  <button
                    key={item.kind + "-" + item.label}
                    className="search-result-btn"
                    onClick={() => {
                      setQuery("");
                      setStationFocus(item.station);
                      setSelectedId(null);
                      flyTo(item.station.lon, item.station.lat, true);
                    }}
                  >
                    <span>
                      {item.label}
                      {item.label !== item.station.name && (
                        <span className="search-result-sub">
                          · {item.station.name}
                        </span>
                      )}
                    </span>
                    <span className="station-marker-badges">
                      {item.station.lineCodes.map((c) => (
                        <span
                          key={c}
                          className="mini-badge"
                          style={{
                            background: VIVID_LINE_COLOR[c],
                            color: LINE_META[c].text,
                          }}
                        >
                          {LINE_LETTER[c]}
                        </span>
                      ))}
                    </span>
                  </button>
                ),
              )}
            </div>
          )}
        </div>

        <div
          className="hud-collapsible"
          style={{ display: mobileCompact ? undefined : "contents" }}
        >
          <div className="hud-status">
            <span className="hud-status-left">
              <span
                className={"status-dot" + (mode === "simulated" ? " sim" : "")}
              />
              {visibleTrains.length} trains{" "}
              {mode === "live" ? "running now" : "simulated"}
            </span>
            <span className="hud-status-age">
              {mode === "live" ? age + "s" : "Off-hrs"}
            </span>
          </div>

          <div className="alerts-bar">
            {alerts.length > 0 ? (
              <button
                type="button"
                className={"alerts-pill has-alerts" + (alertsOpen ? " open" : "")}
                onClick={() => setAlertsOpen((o) => !o)}
              >
                <span className="alert-dot" />
                <span>
                  {alerts.length} Service Alert{alerts.length > 1 ? "s" : ""}
                </span>
                <span className="alert-caret">{alertsOpen ? "▴" : "▾"}</span>
              </button>
            ) : (
              <div className="alerts-pill all-clear">
                <span className="clear-dot" />
                <span>All lines normal</span>
              </div>
            )}
          </div>

          {alertsOpen && alerts.length > 0 && (
            <div className="alerts-drawer">
              {alerts.slice(0, 5).map((a) => (
                <div key={a.id} className="alert-item">
                  <div className="alert-item-head">
                    <span className="alert-type">{a.incidentType}</span>
                    <span className="alert-lines">
                      {a.lines.map((l) => (
                        <span
                          key={l}
                          className="mini-badge"
                          style={{ background: VIVID_LINE_COLOR[l], color: LINE_META[l].text }}
                        >
                          {LINE_LETTER[l]}
                        </span>
                      ))}
                    </span>
                  </div>
                  <p className="alert-desc">{a.description}</p>
                </div>
              ))}
            </div>
          )}

          <div className="hud-divider" />

          <div className="hud-lines-row">
            <span className="hud-row-label">Lines</span>
            <div className="line-pills">
              {LINE_ORDER.map((code) => (
                <button
                  key={code}
                  className={
                    "line-chip" +
                    (filters[code] ? " on" : "") +
                    (affectedLines.has(code) ? " has-alert" : "")
                  }
                  style={{
                    background: VIVID_LINE_COLOR[code],
                    color: LINE_META[code].text,
                  }}
                  title={
                    LINE_META[code].name +
                    " Line" +
                    (affectedLines.has(code) ? " — Active service alert" : "")
                  }
                  onClick={() =>
                    setFilters((prev) => ({ ...prev, [code]: !prev[code] }))
                  }
                >
                  {LINE_LETTER[code]}
                </button>
              ))}
            </div>
          </div>

          <div className="hud-divider" />

          <div className="hud-footer-row">
            <button className="hud-link-btn" onClick={() => setInfoOpen(true)}>
              About Bestlane
            </button>
            {anyFiltered && (
              <button
                className="hud-link-btn"
                onClick={() =>
                  setFilters({
                    RD: true,
                    OR: true,
                    SV: true,
                    BL: true,
                    YL: true,
                    GR: true,
                  })
                }
              >
                Show all lines
              </button>
            )}
          </div>
        </div>
          </>
        )}

        {/* Mobile-only drawer controls (pins, theme + secondary 3D camera controls moved off top/bottom bars) */}
        <div className="drawer-mobile-controls" aria-label="Map display controls">
          <div className="drawer-ctrl-row">
            <span className="drawer-ctrl-label">Stations</span>
            <button
              type="button"
              className={"drawer-cam-btn" + (pinnedOpen ? " active" : "")}
              onClick={() => {
                setPinnedOpen((v) => !v);
                setHudOpen(false);
              }}
            >
              ★ {primaryPinnedChip ? primaryPinnedChip.station.name.split("/")[0].split("-")[0] : "Pin Home"}
            </button>
          </div>
          <div className="drawer-ctrl-row">
            <span className="drawer-ctrl-label">Theme</span>
            <div className="theme-pill" role="group" aria-label="Map theme">
              {(["auto", "day", "night"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={"theme-btn" + (themePref === t ? " active" : "")}
                  onClick={() => setThemePref(t)}
                  title={t === "auto" ? "Auto Day/Night (ET)" : t === "day" ? "Day 3D mode" : "Night 3D mode"}
                >
                  {t === "auto" ? "Auto" : t === "day" ? "☀ Day" : "☾ Night"}
                </button>
              ))}
            </div>
          </div>
          <div className="drawer-ctrl-row">
            <span className="drawer-ctrl-label">Camera</span>
            <div className="drawer-cam-btns">
              <button type="button" className="drawer-cam-btn" onClick={focusCitywide}>City</button>
              <button type="button" className="drawer-cam-btn" onClick={resetCoreView}>DC</button>
              <button type="button" className="drawer-cam-btn" onClick={focusNova}>NoVA</button>
              <button
                type="button"
                className={"drawer-cam-btn" + (cameraPreset === "low" ? " active" : "")}
                onClick={() => setTiltPreset("low")}
              >
                Low
              </button>
              <button type="button" className="drawer-cam-btn" onClick={() => rotateBy(-45)} title="Rotate left 45°">⟲</button>
              <button
                type="button"
                className={"drawer-cam-btn" + (orbiting ? " active" : "")}
                onClick={() => {
                  setRideAlong(false);
                  setOrbiting((o) => !o);
                }}
                title="Smooth 360° orbit"
              >
                360°
              </button>
              <button type="button" className="drawer-cam-btn" onClick={() => rotateBy(45)} title="Rotate right 45°">⟳</button>
              <button type="button" className="drawer-cam-btn" onClick={resetNorth} title="Reset north">N</button>
            </div>
          </div>
        </div>
      </aside>
      )}

      {viewMode === "metro" && visibleStationMarkers.map(({ station, x, y }) => (
        <div
          key={station.code}
          className="station-marker"
          style={{ left: x, top: y }}
        >
          <div className="station-marker-name">{station.name}</div>
          <div className="station-marker-badges">
            {station.lineCodes
              .filter((c) => filters[c])
              .map((code) => (
                <span
                  key={code}
                  className="mini-badge"
                  style={{
                    background: VIVID_LINE_COLOR[code],
                    color: LINE_META[code].text,
                  }}
                >
                  {LINE_LETTER[code]}
                </span>
              ))}
          </div>
        </div>
      ))}

      {(viewMode === "tolls" || viewMode === "compare") && visibleTollPills.map(({ pill, x, y }) => {
        const c = heatColor(pill.price, pill.status);
        return (
          <div
            key={pill.id}
            className="toll-map-pill"
            style={{ left: x, top: y }}
          >
            <span className="toll-map-dot" style={{ background: c }} />
            <span className="toll-map-tag">{pill.corridorTag}</span>
            <span className="toll-map-price" style={{ color: c }}>
              {formatPrice(pill.price, pill.status)}
            </span>
          </div>
        );
      })}

      {(viewMode === "tolls" || viewMode === "compare") && visibleIncidentPins.map(({ incident, x, y }) => (
        <button
          key={incident.id}
          type="button"
          className={"traffic-pin incident-pin sev-" + incident.severity + (selectedIncident?.id === incident.id ? " active" : "")}
          style={{ left: x, top: y }}
          title={`${incident.route} · ${incident.type}`}
          onClick={() => {
            setSelectedIncident(incident);
            setSelectedCamera(null);
          }}
        >
          <span className="inc-glyph">{incident.severity === "workzone" ? "▲" : "!"}</span>
        </button>
      ))}

      {(viewMode === "tolls" || viewMode === "compare") && visibleCameraPins.map(({ camera, x, y }) => (
        <button
          key={camera.id}
          type="button"
          className={"traffic-pin cam-pin" + (selectedCamera?.id === camera.id ? " active" : "")}
          style={{ left: x, top: y }}
          title={`${camera.corridor} · ${camera.description}`}
          onClick={() => {
            setSelectedCamera(camera);
            setSelectedIncident(null);
            setCamRefreshKey(Date.now());
          }}
        >
          <svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.9">
            <rect x="2.5" y="5.5" width="10.5" height="9" rx="2" />
            <path d="M13 8.5l4.5-2.5v8L13 11.5z" />
          </svg>
        </button>
      ))}

      {(viewMode === "tolls" || viewMode === "compare") && selectedCamera && (
        <LiveCameraPlayer
          camera={selectedCamera}
          onClose={() => setSelectedCamera(null)}
        />
      )}

      {(viewMode === "tolls" || viewMode === "compare") && selectedIncident && (
        <section className="traffic-popover incident-popover" aria-label="VDOT traffic incident">
          <div className="tp-head">
            <div className="tp-title-wrap">
              <span className={"tp-badge sev-" + selectedIncident.severity}>
                {selectedIncident.severity === "major"
                  ? "Major Incident"
                  : selectedIncident.severity === "workzone"
                  ? "Work Zone"
                  : "Incident"}
              </span>
              <span className="tp-route-tag">{selectedIncident.route}</span>
            </div>
            <button
              type="button"
              className="tp-icon-btn"
              aria-label="Close incident"
              onClick={() => setSelectedIncident(null)}
            >
              ×
            </button>
          </div>
          <div className="tp-inc-type">{selectedIncident.type}</div>
          <p className="tp-inc-desc">{selectedIncident.description}</p>
          <div className="tp-sub">
            {selectedIncident.location}
            {selectedIncident.mileMarker ? ` · MM ${selectedIncident.mileMarker}` : ""} · VDOT 511
          </div>
        </section>
      )}

      {viewMode === "metro" && visibleTrainPills.map(({ train, x, y }) => (
        <button
          key={train.id}
          className={"train-pill" + (train.id === selectedId ? " selected" : "")}
          style={{ left: x, top: y }}
          onClick={() => {
            setOrbiting(false);
            setSelectedId(train.id);
            setStationFocus(null);
            setRideAlong(true);
          }}
        >
          <span
            className="train-pill-badge"
            style={{
              background: VIVID_LINE_COLOR[train.line],
              color: LINE_META[train.line].text,
            }}
          >
            {LINE_LETTER[train.line]}
          </span>
          <span>
            {train.trainNumber ? `#${train.trainNumber} · ` : ""}
            {train.status === "Boarding"
              ? "At " + train.nextName
              : train.nextName}
          </span>
          {train.status !== "Boarding" && (
            <span className="train-pill-meta">
              · {formatDistance(train.nextDistM)}
            </span>
          )}
        </button>
      ))}

      {(selected || stationFocus) && (
        <section
          className={
            "detail-card" +
            (selected && rideAlong ? " train-following" + (followStopsOpen ? " stops-open" : " stops-closed") : "")
          }
        >
          {selected ? (
            <>
              <div className="detail-head">
                <div className="detail-title-wrap">
                  <span
                    className="detail-line-badge"
                    style={{
                      background: VIVID_LINE_COLOR[selected.line],
                      color: LINE_META[selected.line].text,
                    }}
                  >
                    {LINE_LETTER[selected.line]}
                  </span>
                  <div>
                    <h3 className="detail-title">
                      {LINE_META[selected.line].name}
                      {selected.trainNumber ? ` #${selected.trainNumber}` : ""} to{" "}
                      {selected.destination}
                    </h3>
                    <p className="detail-sub">
                      {selected.status} · {selected.cars}-car train ·{" "}
                      {selected.source === "live" ? "WMATA Live" : "Simulated"}
                    </p>
                  </div>
                </div>
                <button
                  className="detail-close"
                  onClick={() => {
                    setSelectedId(null);
                    setRideAlong(false);
                  }}
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>

              <div className="detail-actions">
                <button
                  className={
                    "detail-action-btn detail-follow-toggle" + (rideAlong ? " primary" : "")
                  }
                  onClick={() => setRideAlong((v) => !v)}
                >
                  {rideAlong ? "Stop following" : "Follow train"}
                </button>
                <button className="detail-action-btn detail-whole-btn" onClick={wholeLine}>
                  Whole line
                </button>
                <button
                  className="detail-action-btn detail-share-btn"
                  onClick={() => copyShareLink({ train: selected.id, mode: "metro" })}
                >
                  Share
                </button>
              </div>

              <div className="follow-angle-bar" role="group" aria-label="Train camera angle">
                <span className="follow-angle-lbl">Camera</span>
                <div className="follow-angle-pills">
                  {(["side", "chase", "top"] as const).map((ang) => (
                    <button
                      key={ang}
                      type="button"
                      className={"follow-angle-btn" + (followAngle === ang && rideAlong ? " active" : "")}
                      onClick={() => {
                        setFollowAngle(ang);
                        followAngleAppliedRef.current += 1;
                        if (!rideAlong) setRideAlong(true);
                      }}
                    >
                      {ang === "side" ? "Side" : ang === "chase" ? "Chase" : "Top"}
                    </button>
                  ))}
                </div>
                {rideAlong && (
                  <button
                    type="button"
                    className="follow-stops-toggle"
                    aria-expanded={followStopsOpen}
                    onClick={() => setFollowStopsOpen((v) => !v)}
                  >
                    Stops {followStopsOpen ? "▴" : "▾"}
                  </button>
                )}
              </div>

              <div className="detail-list">
                <div className="detail-list-label">Upcoming stops</div>
                {upcoming.map((stop) => (
                  <div key={stop.code} className="detail-row">
                    <span>{stop.name}</span>
                    <span className="detail-row-meta">
                      {stop.minutes === 0 ? "Arriving" : stop.minutes + " min"}{" "}
                      · {formatDistance(stop.meters)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : stationFocus ? (
            <>
              <div className="detail-head">
                <div>
                  <h3 className="detail-title">{stationFocus.name}</h3>
                  <p className="detail-sub">{stationFocus.address}</p>
                  <div
                    className="station-marker-badges"
                    style={{ marginTop: 6 }}
                  >
                    {stationFocus.lineCodes.map((code) => (
                      <span
                        key={code}
                        className="mini-badge"
                        style={{
                          background: VIVID_LINE_COLOR[code],
                          color: LINE_META[code].text,
                          width: 18,
                          height: 18,
                          fontSize: 9,
                        }}
                      >
                        {LINE_LETTER[code]}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  className="detail-close"
                  onClick={() => setStationFocus(null)}
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>

              <div className="detail-actions">
                <button
                  className={"detail-action-btn" + (pinnedCodes.includes(stationFocus.code) ? " primary" : "")}
                  onClick={() => togglePinStation(stationFocus.code)}
                >
                  {pinnedCodes.includes(stationFocus.code) ? "★ Pinned Home" : "☆ Pin Home"}
                </button>
                <button
                  className="detail-action-btn"
                  onClick={() => copyShareLink({ station: stationFocus.code, mode: "metro" })}
                >
                  Share
                </button>
              </div>

              {/* Real-time Headway Gaps */}
              {stationFocus.lineCodes.some((c) => headwayGaps[c].length > 0) && (
                <div className="station-gaps-bar">
                  {stationFocus.lineCodes.flatMap((c) =>
                    headwayGaps[c].map((g, idx) => (
                      <span key={`${c}-${idx}`} className="gap-badge">
                        <span
                          className="mini-badge"
                          style={{
                            background: VIVID_LINE_COLOR[c],
                            color: LINE_META[c].text,
                            width: 15,
                            height: 15,
                            fontSize: 8,
                          }}
                        >
                          {LINE_LETTER[c]}
                        </span>
                        {g.maxGapMin}m gap → {g.toward}
                      </span>
                    ))
                  )}
                </div>
              )}

              {/* Live WMATA Next Trains */}
              <div className="detail-list">
                <div className="detail-list-label">
                  {stationPredictions.length > 0 ? "Live next trains (WMATA)" : "Approaching trains"}
                </div>
                {stationPredictions.length > 0 ? (
                  stationPredictions.slice(0, 6).map((p, idx) => (
                    <div key={idx} className="detail-row">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <span
                          className="mini-badge"
                          style={{
                            background: VIVID_LINE_COLOR[p.line],
                            color: LINE_META[p.line].text,
                            width: 18,
                            height: 18,
                            fontSize: 9,
                          }}
                        >
                          {LINE_LETTER[p.line]}
                        </span>
                        <span>{p.destination}</span>
                      </span>
                      <span className="detail-row-meta">
                        {p.minutes === 0 ? "ARR" : p.minutes !== null ? `${p.minutes} min` : "—"} · {p.cars}c
                      </span>
                    </div>
                  ))
                ) : approaching.length === 0 ? (
                  <div className="detail-row">
                    <span className="detail-row-meta">No active trains nearby right now</span>
                  </div>
                ) : (
                  approaching.map((train) => (
                    <button
                      key={train.id}
                      className="detail-row"
                      onClick={() => {
                        setSelectedId(train.id);
                        setStationFocus(null);
                        setRideAlong(true);
                        flyTo(train.lon, train.lat, true);
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <span
                          className="mini-badge"
                          style={{
                            background: VIVID_LINE_COLOR[train.line],
                            color: LINE_META[train.line].text,
                            width: 18,
                            height: 18,
                            fontSize: 9,
                          }}
                        >
                          {LINE_LETTER[train.line]}
                        </span>
                        <span>{train.destination}</span>
                      </span>
                      <span className="detail-row-meta">{formatDistance(train.nextDistM)}</span>
                    </button>
                  ))
                )}
              </div>

              {/* Station Operations: Elevator/Escalator Outages & Parking */}
              {stationInfo && (
                <div className="station-ops">
                  <div className="station-ops-row">
                    <span className="ops-label">Elevators / Escalators</span>
                    {stationInfo.outages.length === 0 ? (
                      <span className="ops-ok">All operational</span>
                    ) : (
                      <span className="ops-warn">
                        {stationInfo.outages.length} outage{stationInfo.outages.length > 1 ? "s" : ""}
                      </span>
                    )}
                  </div>
                  {stationInfo.outages.slice(0, 3).map((o, idx) => (
                    <div key={idx} className="ops-outage-item">
                      <strong>{o.unitType === "ELEVATOR" ? "Elevator" : "Escalator"}</strong> · {o.locationDescription}
                      <span className="ops-outage-sub"> ({o.symptomDescription})</span>
                    </div>
                  ))}
                  <div className="station-ops-row" style={{ marginTop: 6 }}>
                    <span className="ops-label">Parking</span>
                    <span className="ops-val">
                      {stationInfo.parking.hasParking
                        ? `${stationInfo.parking.dailyFee !== null ? `${stationInfo.parking.dailyFee.toFixed(2)}/day` : "Available"}${stationInfo.parking.totalSpaces ? ` · ${stationInfo.parking.totalSpaces.toLocaleString()} spaces` : ""}`
                        : "No WMATA garage"}
                    </span>
                  </div>
                  <div className="ops-note">{stationInfo.parking.notes}</div>
                </div>
              )}
            </>
          ) : null}
        </section>
      )}

      <nav className="bottom-dock" aria-label="Map controls">
        <button className="dock-primary-btn" onClick={locateMe}>
          <svg
            width="13"
            height="13"
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path d="M17.8 2.2a1 1 0 0 0-1.08-.21l-14 5.5a1 1 0 0 0 .06 1.88l5.6 1.9 1.9 5.6a1 1 0 0 0 .93.68h.03a1 1 0 0 0 .92-.62l5.85-13.65a1 1 0 0 0-.21-1.08z" />
          </svg>
          Near me
        </button>

        <div className="dock-clock">
          <span>{clock || "—"}</span>
          <span className="dock-clock-date">· {dateStr}</span>
          <span
            className={"status-dot" + (mode === "simulated" ? " sim" : "")}
          />
        </div>

        <span className="dock-sep" />

        {(viewMode === "tolls" || viewMode === "compare") && (
          <>
            <button
              type="button"
              className={"dock-btn" + (showCameras ? " active" : "")}
              onClick={() => setShowCameras((v) => !v)}
              title="Toggle VDOT live highway cameras"
            >
              Cams
            </button>
            <button
              type="button"
              className={"dock-btn" + (showIncidents ? " active" : "")}
              onClick={() => setShowIncidents((v) => !v)}
              title="Toggle VDOT live incidents"
            >
              Incidents
            </button>
            <span className="dock-sep" />
          </>
        )}
        <button
          className={"dock-btn" + (viewMode !== "metro" ? " dock-hide-sm" : "")}
          onClick={focusCitywide}
          title="Citywide overview"
        >
          City
        </button>
        <button
          className={"dock-btn" + (viewMode !== "metro" ? " dock-hide-sm" : "")}
          onClick={resetCoreView}
          title="DC Core focus"
        >
          DC
        </button>
        <button className="dock-btn dock-hide-sm" onClick={focusNova} title="Northern Virginia focus">
          NoVA
        </button>
        <span className="dock-sep dock-hide-sm" />
        <button
          className={"dock-btn" + (cameraPreset === "top" ? " active" : "")}
          onClick={() => setTiltPreset("top")}
          title="Top-down view"
        >
          Top
        </button>
        <button
          className={"dock-btn" + (cameraPreset === "3d" ? " active" : "")}
          onClick={() => setTiltPreset("3d")}
          title="3D isometric view"
        >
          3D
        </button>
        <button
          className={"dock-btn dock-hide-sm" + (cameraPreset === "low" ? " active" : "")}
          onClick={() => setTiltPreset("low")}
          title="Low side-profile angle"
        >
          Low
        </button>
        <span className="dock-sep dock-hide-sm" />
        <button className="dock-btn dock-hide-sm" onClick={() => rotateBy(-45)} title="Rotate left 45°">
          ⟲
        </button>
        <button
          className={"dock-btn dock-hide-sm" + (orbiting ? " active" : "")}
          onClick={() => {
            setRideAlong(false);
            setOrbiting((o) => !o);
          }}
          title="Smooth 360° orbit"
        >
          360°
        </button>
        <button className="dock-btn dock-hide-sm" onClick={() => rotateBy(45)} title="Rotate right 45°">
          ⟳
        </button>
        <button className="dock-btn dock-hide-sm" onClick={resetNorth} title="Reset north">
          N
        </button>
      </nav>

      {toast && <div className="share-toast" role="status">{toast}</div>}

      {infoOpen && (
        <div className="modal-backdrop" onClick={() => setInfoOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Bestlane</h2>
            <p>
              A live 3D transit, traffic, and Express Lanes toll map starting in
              Washington DC, Northern Virginia, and Maryland (bestlane.live).
            </p>
            <p>
              {mode === "live"
                ? "Train positions are streaming live from WMATA and articulated along real rail geometry, alongside live VDOT Express Lanes tolls, traffic incidents, and highway cameras."
                : "Simulated mode is active while WMATA rail service is closed or unavailable. Trains follow real track geometry and station stops."}
            </p>
            <p>
              Data: WMATA, VDOT, OpenStreetMap, OpenFreeMap. Not affiliated with
              WMATA or VDOT.
            </p>
            <button className="close-btn" onClick={() => setInfoOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="modal-backdrop">
          <div className="modal">
            <p>{error}</p>
          </div>
        </div>
      )}
      <span hidden>{tick}</span>
    </div>
  );
}
