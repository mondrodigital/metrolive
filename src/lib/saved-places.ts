export type PlaceIcon = "💼" | "🏋️" | "✈️" | "📍" | "🛒" | "🍽️";

export const PLACE_ICON_OPTIONS: Array<{ icon: PlaceIcon; label: string }> = [
  { icon: "💼", label: "Work" },
  { icon: "🏋️", label: "Gym" },
  { icon: "✈️", label: "Airport" },
  { icon: "📍", label: "Pin" },
  { icon: "🛒", label: "Errand" },
  { icon: "🍽️", label: "Dining" },
];

export interface SavedHome {
  label: string;
  lat: number;
  lon: number;
}

export interface SavedPlace {
  id: string;
  name: string;
  icon: PlaceIcon;
  label: string;
  lat: number;
  lon: number;
}

export interface SavedPlacesStore {
  home: SavedHome | null;
  destinations: SavedPlace[];
  activeDestId: string | null;
}

export const STORAGE_SAVED_PLACES_V2 = "metro-live:saved-places-v2";
export const LEGACY_HOME_KEY = "metro-live:saved-home-v1";
export const LEGACY_WORK_KEY = "metro-live:saved-work-v1";

export function emptySavedPlaces(): SavedPlacesStore {
  return { home: null, destinations: [], activeDestId: null };
}

export function loadSavedPlaces(): SavedPlacesStore {
  if (typeof window === "undefined") return emptySavedPlaces();
  try {
    const rawV2 = window.localStorage.getItem(STORAGE_SAVED_PLACES_V2);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<SavedPlacesStore>;
      const home =
        parsed.home &&
        typeof parsed.home.label === "string" &&
        Number.isFinite(parsed.home.lat) &&
        Number.isFinite(parsed.home.lon)
          ? parsed.home
          : null;
      const destinations: SavedPlace[] = Array.isArray(parsed.destinations)
        ? parsed.destinations.filter(
            (d): d is SavedPlace =>
              Boolean(d) &&
              typeof d.id === "string" &&
              typeof d.name === "string" &&
              typeof d.label === "string" &&
              Number.isFinite(d.lat) &&
              Number.isFinite(d.lon)
          )
        : [];
      const activeDestId =
        parsed.activeDestId && destinations.some((d) => d.id === parsed.activeDestId)
          ? parsed.activeDestId
          : destinations[0]?.id ?? null;
      return { home, destinations, activeDestId };
    }

    // Migrate legacy v1 Home / Work keys cleanly so nothing is lost
    let home: SavedHome | null = null;
    const destinations: SavedPlace[] = [];
    const rawHome = window.localStorage.getItem(LEGACY_HOME_KEY);
    if (rawHome) {
      const h = JSON.parse(rawHome) as Partial<SavedHome>;
      if (h && typeof h.label === "string" && Number.isFinite(h.lat) && Number.isFinite(h.lon)) {
        home = { label: h.label, lat: h.lat!, lon: h.lon! };
      }
    }
    const rawWork = window.localStorage.getItem(LEGACY_WORK_KEY);
    if (rawWork) {
      const w = JSON.parse(rawWork) as Partial<SavedHome>;
      if (w && typeof w.label === "string" && Number.isFinite(w.lat) && Number.isFinite(w.lon)) {
        destinations.push({
          id: "work",
          name: "Work",
          icon: "💼",
          label: w.label,
          lat: w.lat!,
          lon: w.lon!,
        });
      }
    }
    const migrated: SavedPlacesStore = {
      home,
      destinations,
      activeDestId: destinations[0]?.id ?? null,
    };
    if (home || destinations.length > 0) {
      window.localStorage.setItem(STORAGE_SAVED_PLACES_V2, JSON.stringify(migrated));
    }
    return migrated;
  } catch {
    return emptySavedPlaces();
  }
}

export function saveSavedPlaces(store: SavedPlacesStore): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_SAVED_PLACES_V2, JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
}

export function getMapsGoUrl(
  dest: { lat: number; lon: number; label?: string },
  mode: "drive" | "transit"
): string {
  const isApple =
    typeof navigator !== "undefined" &&
    /iPhone|iPad|iPod|Macintosh/i.test(navigator.userAgent || "");
  if (isApple) {
    return `https://maps.apple.com/?daddr=${dest.lat.toFixed(6)},${dest.lon.toFixed(6)}&dirflg=${
      mode === "transit" ? "r" : "d"
    }`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${dest.lat.toFixed(6)},${dest.lon.toFixed(
    6
  )}&travelmode=${mode === "transit" ? "transit" : "driving"}`;
}

/** Directions that follow a chosen path by passing through a few points on it. */
export function getWayUrl(dest: { lat: number; lon: number }, stops: Array<[number, number]>): string {
  if (!stops.length) return getMapsGoUrl(dest, "drive");
  const at = (lat: number, lon: number) => `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const params = new URLSearchParams({
    api: "1",
    destination: at(dest.lat, dest.lon),
    waypoints: stops.map(([lon, lat]) => at(lat, lon)).join("|"),
    travelmode: "driving",
  });
  return `https://www.google.com/maps/dir/?${params}`;
}

export function getTollStatusBadge(
  toll: number | null
): { label: "Cheap" | "Normal" | "Surging"; tone: "cheap" | "normal" | "surging" } | null {
  if (toll === null || toll <= 0) return null;
  if (toll <= 6) return { label: "Cheap", tone: "cheap" };
  if (toll <= 14) return { label: "Normal", tone: "normal" };
  return { label: "Surging", tone: "surging" };
}
