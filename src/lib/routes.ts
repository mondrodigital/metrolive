import type { SavedPlacesStore } from "@/lib/saved-places";

export interface RoutePoint {
  label: string;
  lat: number;
  lon: number;
}

export interface UsedRoute {
  from: RoutePoint;
  to: RoutePoint;
  uses: number;
  lastUsed: number;
}

export interface RankedRoute extends UsedRoute {
  id: string;
  /** False for routes that come from Home and saved places; those go away with the place. */
  removable: boolean;
}

const STORAGE_KEY = "metro-live:used-routes-v1";
const MAX_STORED = 30;
const DAY_MS = 86_400_000;

/** About 100 m, so the same place found through different searches counts once. */
const spot = (p: { lat: number; lon: number }) => `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;

export function routeId(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number }
): string {
  return `${spot(from)}>${spot(to)}`;
}

function isPoint(p: unknown): p is RoutePoint {
  const q = p as RoutePoint | null;
  return (
    !!q && typeof q.label === "string" && Number.isFinite(q.lat) && Number.isFinite(q.lon)
  );
}

export function loadUsedRoutes(): UsedRoute[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (r): r is UsedRoute =>
        !!r && isPoint(r.from) && isPoint(r.to) && Number.isFinite(r.uses) && Number.isFinite(r.lastUsed)
    );
  } catch {
    return [];
  }
}

export function saveUsedRoutes(routes: UsedRoute[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(routes));
  } catch {
    // Storage is full or blocked: routes last for this visit only
  }
}

/** Adds one use of a route, dropping the least recently used ones past the limit. */
export function recordUse(
  routes: UsedRoute[],
  from: RoutePoint,
  to: RoutePoint,
  now = Date.now()
): UsedRoute[] {
  const id = routeId(from, to);
  const prev = routes.find((r) => routeId(r.from, r.to) === id);
  const next: UsedRoute = { from, to, uses: (prev?.uses ?? 0) + 1, lastUsed: now };
  return [next, ...routes.filter((r) => routeId(r.from, r.to) !== id)]
    .sort((a, b) => b.lastUsed - a.lastUsed)
    .slice(0, MAX_STORED);
}

/**
 * Most-used routes first. Older uses fade over about a month. Home to each saved place
 * starts slightly ahead of a one-time search, so real habits lead and one-offs sink.
 */
export function rankRoutes(
  saved: SavedPlacesStore,
  used: UsedRoute[],
  now = Date.now()
): RankedRoute[] {
  const byId = new Map<string, RankedRoute>();
  for (const r of used) {
    const id = routeId(r.from, r.to);
    byId.set(id, { ...r, id, removable: true });
  }
  const { home } = saved;
  if (home) {
    for (const d of saved.destinations) {
      const id = routeId(home, d);
      const prev = byId.get(id);
      byId.set(id, {
        from: home,
        to: { label: d.label, lat: d.lat, lon: d.lon },
        uses: prev?.uses ?? 0,
        lastUsed: prev?.lastUsed ?? 0,
        id,
        removable: false,
      });
    }
  }
  const score = (r: RankedRoute) =>
    r.uses * Math.exp(-(now - r.lastUsed) / (30 * DAY_MS)) + (r.removable ? 0 : 1.5);
  return [...byId.values()].sort((a, b) => score(b) - score(a));
}
