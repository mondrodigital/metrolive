import type { SavedPlacesStore } from "@/lib/saved-places";
import { routeId, type UsedRoute } from "@/lib/routes";

const KEY = "#places=";

interface Bundle {
  saved: SavedPlacesStore;
  used: UsedRoute[];
}

/** A link that carries saved places and routes to another browser. They sit after the #, so they never reach the server. */
export function placesLink(saved: SavedPlacesStore, used: UsedRoute[]): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ saved, used }));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${window.location.origin}/${KEY}${b64}`;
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
