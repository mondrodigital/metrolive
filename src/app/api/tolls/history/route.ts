import { NextResponse } from "next/server";
import { getTollHistoryOnly } from "@/lib/tolls-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getTollHistoryOnly();
    return NextResponse.json(
      { updatedAt: new Date().toISOString(), ...data },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: "Failed to read toll history", detail: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
