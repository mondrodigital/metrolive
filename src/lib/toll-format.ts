import type { CorridorLive, CorridorStatus } from "@/lib/tolls-service";

export function heatColor(price: number | null, status: CorridorStatus): string {
  if (status === "unavailable" || status === "closed" || price === null) return "#64748b";
  if (status === "free-off-peak" || price <= 3) return "#10b981";
  if (price <= 10) return "#f59e0b";
  if (price <= 20) return "#f97316";
  return "#ef4444";
}

export function formatPrice(price: number | null, status: CorridorStatus): string {
  if (status === "unavailable") return "No price";
  if (status === "closed") return "Closed";
  if (status === "free-off-peak" || price === 0) return "Free";
  if (price === null) return "No price";
  return `$${price.toFixed(2)}`;
}

/** One line on roads whose prices have stopped coming in. Null when they're all fine. */
export function outageNote(corridors: Array<Pick<CorridorLive, "shortName" | "outage">>): string | null {
  const down = corridors.filter((c) => c.outage);
  if (!down.length) return null;
  const names = down.map((c) => c.shortName);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  const since = down.length === 1 ? down[0].outage!.since : null;
  const when = since
    ? ` since ${new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(since)}`
    : " right now";
  return `No ${list} prices from the operator${when}. Check the road signs before you get on.`;
}
