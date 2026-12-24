import { NextResponse } from "next/server";
import type { LineCode, Prediction } from "@/lib/types";

export const dynamic = "force-dynamic";

const LINE_FROM_CODE: Record<string, LineCode> = {
  RD: "RD",
  OR: "OR",
  SV: "SV",
  BL: "BL",
  YL: "YL",
  GR: "GR",
  RED: "RD",
  ORANGE: "OR",
  SILVER: "SV",
  BLUE: "BL",
  YELLOW: "YL",
  GREEN: "GR",
};

const cache = new Map<string, { at: number; predictions: Prediction[] }>();

export async function GET(request: Request) {
  const key = process.env.WMATA_API_KEY;
  const station = new URL(request.url).searchParams.get("station") || "";
  if (!/^[A-Z][0-9]{2}$/.test(station)) {
    return NextResponse.json({ error: "invalid station" }, { status: 400 });
  }
  if (!key) {
    return NextResponse.json({ mode: "simulated", predictions: [] });
  }
  const hit = cache.get(station);
  if (hit && Date.now() - hit.at < 15000) {
    return NextResponse.json({ mode: "live", predictions: hit.predictions });
  }
  try {
    const response = await fetch(
      `https://api.wmata.com/StationPrediction.svc/json/GetPrediction/${station}`,
      { headers: { api_key: key }, cache: "no-store" },
    );
    if (!response.ok) throw new Error("predictions failed");
    const body = (await response.json()) as {
      Trains?: Array<{
        Line?: string;
        DestinationName?: string;
        Destination?: string;
        Min?: string;
        Car?: string;
      }>;
    };
    const predictions: Prediction[] = [];
    for (const train of body.Trains || []) {
      const line = LINE_FROM_CODE[train.Line || ""];
      if (!line) continue;
      const raw = train.Min || "";
      const minutes =
        raw === "ARR" || raw === "BRD" ? 0 : raw === "" || raw === "---" ? null : Number(raw);
      predictions.push({
        line,
        destination: train.DestinationName || train.Destination || "Metro",
        minutes: Number.isFinite(minutes as number) ? (minutes as number) : null,
        cars: Number(train.Car) || 6,
      });
    }
    cache.set(station, { at: Date.now(), predictions });
    return NextResponse.json({ mode: "live", predictions });
  } catch {
    return NextResponse.json({ mode: "simulated", predictions: [] });
  }
}
