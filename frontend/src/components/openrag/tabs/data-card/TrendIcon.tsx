import { ArrowUp, ArrowDown, Minus } from "lucide-react";

export function TrendIcon({ trend }: { trend: "up" | "down" | "stable" }) {
  if (trend === "up") return <ArrowUp className="h-3 w-3 text-[var(--accent-green)]" />;
  if (trend === "down") return <ArrowDown className="h-3 w-3 text-[var(--accent-red)]" />;
  return <Minus className="h-3 w-3 text-white/40" />;
}
