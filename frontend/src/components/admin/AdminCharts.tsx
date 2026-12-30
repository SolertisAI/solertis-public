"use client";

import { useLanguage } from "@/context/LanguageContext";
import type { FullDashboard } from "@/services/adminService";
import { formatCredits } from "./adminFormat";
import { SparkBar } from "./AdminStatCard";

export function GMVChart({ monthly }: { monthly: FullDashboard["gmv"] }) {
  const { t, lang } = useLanguage();
  const locale = lang === "zh" ? "zh-CN" : lang === "pt" ? "pt-BR" : lang;
  if (!monthly || monthly.length === 0) return null;
  const maxVal = Math.max(...monthly.map((m) => Number(m.total_amount_cents)));
  return (
    <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <h3 className="mb-3 font-mono text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {t("admin.gmvTrend")}
      </h3>
      <div className="space-y-1.5">
        {monthly.slice(0, 12).map((m) => (
          <SparkBar
            key={`${m.month}-${(m as any).stream || (m as any).resource_type || ""}`}
            label={new Date(m.month + "-01").toLocaleDateString(locale, {
              month: "short",
              year: "2-digit",
            })}
            value={Number(m.total_amount_cents)}
            max={maxVal}
          />
        ))}
      </div>
    </div>
  );
}

export function CostsByProvider({
  costs,
}: {
  costs: FullDashboard["costs"];
}) {
  const { t } = useLanguage();
  if (!costs.by_provider || Object.keys(costs.by_provider).length === 0) {
    return (
      <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
        <h3 className="mb-3 font-mono text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
          {t("admin.opCostsTitle")}
        </h3>
        <p className="text-xs text-[var(--text-muted)]">{t("admin.noCosts")}</p>
      </div>
    );
  }
  const maxVal = Math.max(
    ...Object.values(costs.by_provider).map((p) => p.total_cents),
  );
  return (
    <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <h3 className="mb-3 font-mono text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {t("admin.costsByProviderTitle")}
      </h3>
      <div className="space-y-1.5">
        {Object.entries(costs.by_provider).map(([provider, data]) => (
          <SparkBar
            key={provider}
            label={provider.charAt(0).toUpperCase() + provider.slice(1)}
            value={data.total_cents}
            max={maxVal}
          />
        ))}
      </div>
    </div>
  );
}

export function KPITable({ kpis }: { kpis: FullDashboard["kpis"] }) {
  const { t, lang } = useLanguage();
  const locale = lang === "zh" ? "zh-CN" : lang === "pt" ? "pt-BR" : lang;
  if (!kpis || kpis.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded border border-[var(--border-subtle)] bg-[var(--bg-card)]">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-[var(--border-subtle)] text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
            <th className="p-3">{t("admin.month")}</th>
            <th className="p-3">{t("admin.payingUsers")}</th>
            <th className="p-3">{t("admin.creators")}</th>
            <th className="p-3">{t("admin.consumers")}</th>
            <th className="p-3">{t("admin.liquidity")}</th>
            <th className="p-3">{t("admin.chatGmv")}</th>
            <th className="p-3">{t("admin.platformFee")}</th>
            <th className="p-3">{t("admin.takeRate")}</th>
          </tr>
        </thead>
        <tbody>
          {kpis.slice(0, 12).map((k) => (
            <tr
              key={`${k.month}-${(k as any).resource_type || "kpi"}`}
              className="border-b border-[var(--border-subtle)] font-mono text-xs last:border-0 hover:bg-[var(--bg-deep)]"
            >
              <td className="p-3">
                {new Date(k.month + "-01").toLocaleDateString(locale, {
                  month: "short",
                  year: "numeric",
                })}
              </td>
              <td className="p-3">{k.paying_users ?? 0}</td>
              <td className="p-3">{k.active_creators ?? 0}</td>
              <td className="p-3">{k.active_consumers ?? 0}</td>
              <td className="p-3">
                {k.liquidity_ratio != null ? k.liquidity_ratio.toFixed(2) : "—"}
              </td>
              <td className="p-3">{formatCredits(k.chat_gmv_cents ?? 0)}</td>
              <td className="p-3">{formatCredits(k.total_platform_fee_cents ?? 0)}</td>
              <td className="p-3">
                {k.take_rate_pct != null ? `${k.take_rate_pct}%` : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DefaultProjectionCard({
  projection,
}: {
  projection: FullDashboard["default_projection"];
}) {
  const { t } = useLanguage();
  return (
    <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <h3 className="mb-3 font-mono text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {t("admin.defaultProjection")}
      </h3>
      <div className="space-y-2 font-mono text-xs">
        <div className="flex justify-between">
          <span className="text-[var(--text-muted)]">{t("admin.monthlyNetBurn")}</span>
          <span className="text-[var(--text-primary)]">
            {formatCredits(projection.monthly_net_burn_cents)}
            {t("admin.perMonth")}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--text-muted)]">{t("admin.estMonthlyGrowth")}</span>
          <span className="text-[var(--text-primary)]">
            {projection.estimated_monthly_growth_rate_pct}%
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--text-muted)]">
            {t("admin.monthsToProfitability")}
          </span>
          <span className="text-[var(--text-primary)]">
            {projection.months_to_profitability_at_current_growth}
          </span>
        </div>
        <div className="mt-2 rounded bg-[var(--bg-deep)] p-2 text-[var(--text-muted)]">
          {projection.note}
        </div>
      </div>
    </div>
  );
}
