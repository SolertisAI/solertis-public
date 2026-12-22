"use client";

import { CircleDot } from "lucide-react";
import { STATUS_COLORS } from "@/lib/theme";

export function RagStatusDot({ status, size = "sm" }: { status: string; size?: "sm" | "md" }) {
  const color = STATUS_COLORS[status] || STATUS_COLORS.online;
  return (
    <span className={`flex items-center gap-1 mono text-[7px] uppercase tracking-widest ${size === "md" ? "text-[9px]" : ""}`} style={{ color }}>
      <span className={`${size === "md" ? "h-2 w-2" : "h-1.5 w-1.5"} rounded-full`} style={{ backgroundColor: color }} />
      {status}
    </span>
  );
}
