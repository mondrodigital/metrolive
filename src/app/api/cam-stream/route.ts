import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const ALLOWED_HOST_PATTERNS = [
  /^media-sfs\d*\.vdotcameras\.com$/i,
  /^snapshot\.vdotcameras\.com$/i,
  /^[a-z0-9-]+\.vdotcameras\.com$/i,
  /^511\.vdot\.virginia\.gov$/i,
];

function isAllowedCameraUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWED_HOST_PATTERNS.some((re) => re.test(parsed.hostname))) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const target = searchParams.get("url") || "";
  const parsed = isAllowedCameraUrl(target);
  if (!parsed) {
    return NextResponse.json({ error: "Invalid camera stream URL" }, { status: 400 });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(parsed.toString(), {
      signal: ctrl.signal,
      cache: "no-store",
      headers: {
        "User-Agent": "MetroLiveDC/2.1",
        Accept: "*/*",
      },
    });
    if (!res.ok) {
      return NextResponse.json({ error: `Upstream ${res.status}` }, { status: 502 });
    }

    const contentType = res.headers.get("content-type") || "application/octet-stream";
    const isPlaylist =
      parsed.pathname.endsWith(".m3u8") ||
      contentType.toLowerCase().includes("mpegurl");

    if (isPlaylist) {
      const text = await res.text();
      const base = new URL(".", parsed);
      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) {
            // Also rewrite URI="..." inside #EXT-X-MAP or #EXT-X-KEY tags if present
            if (trimmed.includes('URI="')) {
              return trimmed.replace(/URI="([^"]+)"/g, (_m, uri) => {
                const abs = new URL(uri, base).toString();
                return `URI="/api/cam-stream?url=${encodeURIComponent(abs)}"`;
              });
            }
            return line;
          }
          const abs = new URL(trimmed, base).toString();
          return `/api/cam-stream?url=${encodeURIComponent(abs)}`;
        })
        .join("\n");

      return new NextResponse(rewritten, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    const body = await res.arrayBuffer();
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: "Stream proxy failed", detail: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  } finally {
    clearTimeout(timer);
  }
}
