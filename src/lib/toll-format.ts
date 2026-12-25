import type { CorridorStatus } from "@/lib/tolls-service";

export function heatColor(price: number | null, status: CorridorStatus): string {
  if (status === "unavailable" || status === "closed" || price === null) return "#64748b";
  if (status === "free-off-peak" || price <= 3) return "#10b981";
  if (price <= 10) return "#f59e0b";
  if (price <= 20) return "#f97316";
  return "#ef4444";
}

export function formatPrice(price: number | null, status: CorridorStatus): string {
  if (status === "unavailable") return "N/A";
  if (status === "closed") return "Closed";
  if (status === "free-off-peak" || price === 0) return "Free";
  if (price === null) return "N/A";
  return `$${price.toFixed(2)}`;
}
