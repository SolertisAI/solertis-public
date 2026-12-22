import type { RagNetwork } from "@/data/rags";

export function statusColor(rag: RagNetwork): string {
  return {
    online: "var(--accent-green)",
    degraded: "var(--accent-amber)",
  }[rag.status] || "var(--text-dim)";
}

export function trendColor(t: "up" | "down" | "stable"): string {
  return t === "up"
    ? "text-[var(--accent-green)]"
    : t === "down"
      ? "text-[var(--accent-red)]"
      : "text-white/40";
}
