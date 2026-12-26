import { NextResponse } from "next/server";
import { findParking, type ParkingOption, type ParkingPayload } from "@/lib/parking";

export const dynamic = "force-dynamic";

const CACHE_MS = 24 * 3_600_000;
const cache = new Map<string, { at: number; options: ParkingOption[] }>();

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const lat = Number(q.get("lat"));
  const lon = Number(q.get("lon"));
  if (!q.get("lat") || !q.get("lon") || !Number.isFinite(lat + lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "lat and lon are required" }, { status: 400 });
  }
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json({ options: hit.options, available: true } satisfies ParkingPayload);
  }
  const tried: string[] = [];
  if (q.has("why")) {
    const t = Date.now();
    const p = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&radius=0.8&limit=50&osm_tag=amenity:parking`, { headers: { "User-Agent": "Bestlane/1.0" } });
    tried.push(`photon ${p.status} ${Date.now() - t}ms ${(await p.text()).slice(0, 1500)}`);
  }
  const options = await findParking(lat, lon, tried);
  if (!options) {
    console.warn("parking list", tried.join(", "));
    return NextResponse.json({ options: [], available: false, ...(q.has("why") && { tried }) }, {
      headers: { "x-parking-tried": tried.join(", ").replace(/[^\x20-\x7e]/g, " ").slice(0, 300) },
    });
  }
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), options });
  return NextResponse.json({ options, available: true } satisfies ParkingPayload);
}
