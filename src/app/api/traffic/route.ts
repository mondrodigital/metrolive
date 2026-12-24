import { NextResponse } from "next/server";
import { getLiveTraffic } from "@/lib/traffic-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getLiveTraffic();
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "Failed to load VDOT 511 traffic",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
