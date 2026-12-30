"use client";

import { ShieldCheck } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import type { AdminRole } from "@/services/adminService";
import { formatCredits } from "./adminFormat";

export function StatCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: "green" | "red" | "cyan" | "yellow";
}) {
  const borderColor = {
    green: "border-[var(--accent-green)]",
    red: "border-[var(--accent-red)]",
    cyan: "border-[var(--accent-cyan)]",
    yellow: "border-[var(--accent-yellow)]",
  }[accent || "cyan"];

  return (
    <div className={`rounded border ${borderColor} bg-[var(--bg-card)] p-4`}>
      <div className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
        {label}
      </div>
      <div className="mt-1 font-mono text-2xl font-bold text-[var(--text-primary)]">
        {value}
      </div>
      {sub && (
        <div className="mt-0.5 text-xs text-[var(--text-muted)]">{sub}</div>
      )}
    </div>
  );
}

export function SparkBar({
  value,
  max,
  label,
}: {
  value: number;
  max: number;
  label: string;
}) {
  const pct = max > 0 ? Math.min((value / max) * 100, 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1">
        <div className="mb-0.5 flex justify-between text-xs text-[var(--text-muted)]">
          <span>{label}</span>
          <span>{formatCredits(value)}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-[var(--bg-deep)]">
          <div
            className="h-full rounded-full bg-[var(--accent-cyan)] transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export function AdminRoleBadge({ role }: { role: AdminRole }) {
  const { t } = useLanguage();
  const styles: Record<AdminRole, string> = {
    SUPER_ADMIN:
      "border-[var(--accent-cyan)]/50 bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]",
    FINANCE:
      "border-[var(--accent-green)]/50 bg-[var(--accent-green)]/15 text-[var(--accent-green)]",
    AUDITOR:
      "border-[var(--accent-yellow)]/50 bg-[var(--accent-yellow)]/15 text-[var(--accent-yellow)]",
  };
  return (
    <span
      data-testid="admin-role-badge"
      className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${styles[role]}`}
    >
      <ShieldCheck className="h-3 w-3" />
      {role}
      {role === "AUDITOR" && (
        <span className="ml-1 opacity-80">({t("admin.readOnly")})</span>
      )}
    </span>
  );
}
