import { NextResponse } from "next/server";
import { getTollHistoryAnalytics } from "@/lib/tolls-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getTollHistoryAnalytics();
    return NextResponse.json(data, {
      headers: { "Cache-Control": "public, max-age=60, s-maxage=60" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: "Failed to read toll history", detail: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
