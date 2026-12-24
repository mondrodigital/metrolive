import { NextResponse } from "next/server";
import { getLiveTolls } from "@/lib/tolls-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getLiveTolls(false);
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: "Failed to load live tolls", detail: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
