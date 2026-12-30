"use client";

import { useState } from "react";
import { ShieldCheck, DollarSign, AlertTriangle, RefreshCw } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import type { Snapshot, StartupMetrics } from "@/services/adminService";
import { formatCredits } from "./adminFormat";
import { StatCard } from "./AdminStatCard";

export function SnapshotGrid({ snapshot }: { snapshot: Snapshot }) {
  const { t } = useLanguage();
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard
        label={t("admin.gmv")}
        value={formatCredits(snapshot.gmv_cents)}
        sub={t("admin.gmvSub")}
        accent="cyan"
      />
      <StatCard
        label={t("admin.mrr")}
        value={formatCredits(snapshot.mrr_cents)}
        sub={`ARR: ${formatCredits(snapshot.arr_cents)}`}
        accent="green"
      />
      <StatCard
        label={t("admin.takeRate")}
        value={`${snapshot.take_rate_pct}%`}
        sub={t("admin.platformCommission")}
        accent="yellow"
      />
      <StatCard
        label={t("admin.netBurn")}
        value={formatCredits(snapshot.net_burn_cents)}
        sub={snapshot.net_burn_cents > 0 ? t("admin.burningCash") : t("admin.breakEven")}
        accent={snapshot.net_burn_cents > 0 ? "red" : "green"}
      />
    </div>
  );
}

export function StartupMetricsGrid({
  metrics,
  canWrite,
  treasuryConflict,
  onReloadConflict,
  onUpdateCash,
}: {
  metrics: StartupMetrics;
  canWrite: boolean;
  treasuryConflict: string | null;
  onReloadConflict: () => void;
  onUpdateCash: (cents: number) => Promise<void> | void;
}) {
  const { t } = useLanguage();
  const [editingCash, setEditingCash] = useState(false);
  const [cashVal, setCashVal] = useState((metrics.cash_balance_cents / 100).toString());

  const handleSaveCash = async () => {
    const parsed = Math.max(0, Math.round(parseFloat(cashVal) * 100));
    await onUpdateCash(parsed);
    setEditingCash(false);
  };

  return (
    <div className="rounded border border-[var(--accent-cyan)]/30 bg-[var(--bg-card)] p-4 space-y-4">
      {treasuryConflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--accent-yellow)]/60 bg-[var(--accent-yellow)]/10 px-3 py-2 font-mono text-xs text-[var(--accent-yellow)]"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {treasuryConflict}
          </span>
          <button
            onClick={onReloadConflict}
            className="inline-flex items-center gap-1 rounded border border-[var(--accent-yellow)]/60 px-2.5 py-1 text-[10px] font-bold uppercase hover:bg-[var(--accent-yellow)]/20"
          >
            <RefreshCw className="h-3 w-3" />
            {t("admin.reloadLatest")}
          </button>
        </div>
      )}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
        <div>
          <h3 className="font-mono text-sm font-bold uppercase tracking-wider text-[var(--accent-cyan)] flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" />
            Unit Economics & Métricas Clave de Startup
          </h3>
          <p className="text-xs text-[var(--text-muted)]">
            Métricas clave para salud financiera, unit economics y caja.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!canWrite ? (
            <span className="font-mono text-[10px] px-3 py-1 uppercase font-bold flex items-center gap-1 rounded border border-[var(--border-subtle)] text-[var(--text-muted)]">
              <DollarSign className="h-3 w-3" />
              Caja: {formatCredits(metrics.cash_balance_cents)}
            </span>
          ) : !editingCash ? (
            <button
              onClick={() => {
                setCashVal((metrics.cash_balance_cents / 100).toString());
                setEditingCash(true);
              }}
              className="btn-cyber text-[10px] px-3 py-1 uppercase font-bold flex items-center gap-1"
            >
              <DollarSign className="h-3 w-3" />
              Caja: {formatCredits(metrics.cash_balance_cents)}
            </button>
          ) : (
            <div className="flex items-center gap-2 font-mono text-xs">
              <span>$ USD:</span>
              <input
                type="number"
                value={cashVal}
                onChange={(e) => setCashVal(e.target.value)}
                className="w-24 rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-2 py-1 text-xs text-[var(--text-primary)]"
              />
              <button
                onClick={handleSaveCash}
                className="rounded bg-[var(--accent-green)]/20 px-2 py-1 font-bold text-[var(--accent-green)] hover:bg-[var(--accent-green)]/40"
              >
                Guardar
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          label="LTV (Lifetime Value)"
          value={formatCredits(metrics.ltv_cents)}
          sub="Valor estimado generado por usuario"
          accent="cyan"
        />
        <StatCard
          label="CAC (Costo Adquisición)"
          value={formatCredits(metrics.cac_cents)}
          sub="Marketing / Nuevos Usuarios"
          accent="yellow"
        />
        <StatCard
          label="Ratio LTV : CAC"
          value={`${metrics.ltv_cac_ratio}x`}
          sub={
            metrics.ltv_health === "green"
              ? "Excelente (> 3.0x)"
              : metrics.ltv_health === "yellow"
                ? "Aceptable (1.0x - 3.0x)"
                : "Riesgo (< 1.0x)"
          }
          accent={metrics.ltv_health}
        />
        <StatCard
          label="User Churn Rate (%)"
          value={`${metrics.churn_rate_pct}%`}
          sub="Abandono estimado mensual"
          accent={metrics.churn_rate_pct < 5 ? "green" : "red"}
        />
        <StatCard
          label="Margen Bruto (Gross Margin)"
          value={`${metrics.gross_margin_pct}%`}
          sub="Ingresos netos tras COGS de IA"
          accent={metrics.gross_margin_pct >= 50 ? "green" : "yellow"}
        />
        <StatCard
          label="Runway Estimado"
          value={
            typeof metrics.runway_months === "number"
              ? `${metrics.runway_months} Meses`
              : "Rentable (Caja Infinita)"
          }
          sub={`Saldo Caja: ${formatCredits(metrics.cash_balance_cents)}`}
          accent={metrics.runway_health}
        />
      </div>
    </div>
  );
}
