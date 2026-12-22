"use client";

import { Database, Cpu, Shield, Box, type LucideIcon } from "lucide-react";
import type { RagNetwork } from "@/data/rags";

const CATEGORY_ICONS: Record<RagNetwork["category"], LucideIcon> = {
  fintech: Database,
  research: Cpu,
  security: Shield,
  legal: Box,
  code: Box,
  science: Cpu,
  marketing: Box,
  general: Box,
};

export function RagCategoryIcon({ category, size = "lg" }: { category: RagNetwork["category"]; size?: "sm" | "lg" }) {
  const Icon = CATEGORY_ICONS[category] || Box;
  return (
    <Icon className={size === "sm" ? "h-6 w-6" : "h-12 w-12 opacity-60"} />
  );
}
