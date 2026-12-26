import { NextResponse } from "next/server";
import { findParking, type ParkingOption, type ParkingPayload } from "@/lib/parking";

export const dynamic = "force-dynamic";

/** Garages rarely move, so a good answer is kept for a month. */
const KEEP_S = 30 * 86_400;
const memory = new Map<string, ParkingOption[]>();

/** The host's shared cache, when there is one. It outlives this process. */
const shared = () => (globalThis.caches as unknown as { default?: Cache } | undefined)?.default;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const lat = Number(q.get("lat"));
  const lon = Number(q.get("lon"));
  if (!q.get("lat") || !q.get("lon") || !Number.isFinite(lat + lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "lat and lon are required" }, { status: 400 });
  }
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const reply = (options: ParkingOption[]) =>
    NextResponse.json({ options, available: true } satisfies ParkingPayload);
  const cacheUrl = `https://bestlane.internal/parking/v1/${key}`;
  const known =
    memory.get(key) ??
    (await shared()
      ?.match(cacheUrl)
      .then((r) => r?.json() as Promise<ParkingOption[]> | undefined)
      .catch(() => undefined));
  if (known) {
    memory.set(key, known);
    return reply(known);
  }
  const tried: string[] = [];
  const options = await findParking(lat, lon, tried);
  if (!options) {
    console.warn("parking list", tried.join(", "));
    return NextResponse.json({ options: [], available: false } satisfies ParkingPayload, {
      headers: { "x-parking-tried": tried.join(", ").replace(/[^\x20-\x7e]/g, " ").slice(0, 300) },
    });
  }
  if (memory.size > 300) memory.delete(memory.keys().next().value!);
  memory.set(key, options);
  await shared()
    ?.put(cacheUrl, new Response(JSON.stringify(options), { headers: { "Cache-Control": `max-age=${KEEP_S}` } }))
    .catch(() => {});
  return reply(options);
}
