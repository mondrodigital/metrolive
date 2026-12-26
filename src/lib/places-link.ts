import type { SavedPlacesStore } from "@/lib/saved-places";
import { routeId, type UsedRoute } from "@/lib/routes";

const KEY = "#places=";

interface Bundle {
  saved: SavedPlacesStore;
  used: UsedRoute[];
}

function pack(bundle: Bundle): string {
  const bytes = new TextEncoder().encode(JSON.stringify(bundle));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A link that carries saved places and routes to another browser. They sit after the #, so they never reach the server. */
export function placesLink(saved: SavedPlacesStore, used: UsedRoute[]): string {
  return `${window.location.origin}/${KEY}${pack({ saved, used })}`;
}

const isSpot = (p: unknown) => {
  const q = p as { label?: unknown; lat?: unknown; lon?: unknown } | null;
  return !!q && typeof q.label === "string" && Number.isFinite(q.lat) && Number.isFinite(q.lon);
};

/** Null when the address has no places in it, or they can't be read. */
export function readPlacesLink(hash: string): Bundle | null {
  if (!hash.startsWith(KEY)) return null;
  try {
    const bin = atob(hash.slice(KEY.length).replace(/-/g, "+").replace(/_/g, "/"));
    const raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as Partial<Bundle>;
    const destinations = (raw.saved?.destinations ?? []).filter(
      (d) => isSpot(d) && typeof d.id === "string" && typeof d.name === "string" && typeof d.icon === "string"
    );
    return {
      saved: {
        home: isSpot(raw.saved?.home) ? raw.saved!.home : null,
        destinations,
        activeDestId: destinations[0]?.id ?? null,
      },
      used: (Array.isArray(raw.used) ? raw.used : []).filter(
        (r) => isSpot(r?.from) && isSpot(r?.to) && Number.isFinite(r.uses) && Number.isFinite(r.lastUsed)
      ),
    };
  } catch {
    return null;
  }
}

/** Adds what a link brought without replacing anything already here. */
export function mergePlaces(here: Bundle, link: Bundle): Bundle {
  const spot = (p: { lat: number; lon: number }) => `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
  const ids = new Set(here.saved.destinations.map((d) => d.id));
  const spots = new Set(here.saved.destinations.map(spot));
  const destinations = [
    ...here.saved.destinations,
    ...link.saved.destinations.filter((d) => !ids.has(d.id) && !spots.has(spot(d))),
  ];
  const routes = new Set(here.used.map((r) => routeId(r.from, r.to)));
  return {
    saved: {
      home: here.saved.home ?? link.saved.home,
      destinations,
      activeDestId: here.saved.activeDestId ?? destinations[0]?.id ?? null,
    },
    used: [...here.used, ...link.used.filter((r) => !routes.has(routeId(r.from, r.to)))],
  };
}

const COOKIE = "bl_places";
const JOINED = "metro-live:places-shared-v1";

/**
 * Every test link has its own address, and browsers keep storage apart by address. They all share
 * a parent address though, so a cookie there keeps places when a new test link comes out.
 * Returns null on the real site, where normal storage is enough.
 */
function testParent(): string | null {
  const m = window.location.hostname.match(/([a-z0-9-]+\.workers\.dev)$/);
  return m ? m[1] : null;
}

export function shareAcrossTestLinks(bundle: Bundle): void {
  const parent = testParent();
  if (!parent) return;
  const used = [...bundle.used].sort((a, b) => b.uses - a.uses);
  // Browsers drop cookies over about 4,000 characters, so leave out the least used routes first
  for (const keep of [8, 4, 0]) {
    const value = pack({ saved: bundle.saved, used: used.slice(0, keep) });
    if (value.length > 3800) continue;
    document.cookie = `${COOKIE}=${value}; domain=${parent}; path=/; max-age=31536000; secure; samesite=lax`;
    break;
  }
}

/** The places to start with here, including any saved on another test link. */
export function withOtherTestLinks(here: Bundle): Bundle {
  if (!testParent()) return here;
  const value = document.cookie.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`))?.[1];
  const shared = value ? readPlacesLink(KEY + value) : null;
  let next = here;
  if (shared) {
    // After the first visit the shared copy leads, so a place removed on one link stays removed on all
    const joined = window.localStorage.getItem(JOINED);
    next = joined ? { saved: shared.saved, used: mergePlaces(here, shared).used } : mergePlaces(here, shared);
  }
  window.localStorage.setItem(JOINED, "1");
  shareAcrossTestLinks(next);
  return next;
}
