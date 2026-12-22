"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import {
  ExternalLink,
  Lock,
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  LogIn,
  Copy,
  Check,
  Plus,
  Trash2,
  DollarSign,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import { Footer } from "@/components/openrag/Footer";
import { supabase } from "@/lib/supabaseClient";
import { ApiRequestError, getJwt, syncAuthSession } from "@/services/apiClient";
import {
  getFullDashboard,
  getTreasury,
  verifyAdminSession,
  getExpenses,
  createExpense,
  deleteExpense,
  getAssets,
  createAsset,
  deleteAsset,
  updateTreasury,
  type AdminRole,
  type FullDashboard,
  type Snapshot,
  type StartupMetrics,
  type ExpenseItem,
  type AssetItem,
} from "@/services/adminService";

function formatCredits(cents: number): string {
  const abs = Math.abs(cents ?? 0);
  if (abs >= 100000) return `$${(abs / 100).toLocaleString()}`;
  if (abs >= 100) return `$${(abs / 100).toFixed(0)}`;
  return `$${(abs / 100).toFixed(2)}`;
}

function StatCard({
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

function VerdictBadge({ verdict }: { verdict: string }) {
  const isAlive = verdict === "DEFAULT_ALIVE";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-xs font-bold uppercase tracking-wider ${
        isAlive
          ? "bg-[var(--accent-green)]/20 text-[var(--accent-green)]"
          : "bg-[var(--accent-red)]/20 text-[var(--accent-red)]"
      }`}
    >
      <span
        className={`h-2 w-2 rounded-full ${isAlive ? "bg-[var(--accent-green)]" : "bg-[var(--accent-red)]"}`}
      />
      {verdict === "DEFAULT_ALIVE" ? "DEFAULT ALIVE" : "DEFAULT DEAD"}
    </span>
  );
}

function SparkBar({ value, max, label }: { value: number; max: number; label: string }) {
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

function SnapshotGrid({ snapshot }: { snapshot: Snapshot }) {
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

function AdminRoleBadge({ role }: { role: AdminRole }) {
  const { t } = useLanguage();
  const styles: Record<AdminRole, string> = {
    SUPER_ADMIN: "border-[var(--accent-cyan)]/50 bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]",
    FINANCE: "border-[var(--accent-green)]/50 bg-[var(--accent-green)]/15 text-[var(--accent-green)]",
    AUDITOR: "border-[var(--accent-yellow)]/50 bg-[var(--accent-yellow)]/15 text-[var(--accent-yellow)]",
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

function StartupMetricsGrid({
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

function ExpensesAndAssetsPanel({
  onRefresh,
  canWrite,
}: {
  onRefresh: () => void;
  canWrite: boolean;
}) {
  const [activeTab, setActiveTab] = useState<"expenses" | "assets">("expenses");
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [loading, setLoading] = useState(false);

  // Exp form state
  const [expAmount, setExpAmount] = useState("");
  const [expCat, setExpCat] = useState<ExpenseItem["category"]>("hosting");
  const [expProv, setExpProv] = useState("");
  const [expDesc, setExpDesc] = useState("");

  // Asset form state
  const [assetName, setAssetName] = useState("");
  const [assetCost, setAssetCost] = useState("");
  const [assetRate, setAssetRate] = useState("30");
  const [assetDate, setAssetDate] = useState(new Date().toISOString().slice(0, 10));
  const [assetDesc, setAssetDesc] = useState("");

  const loadData = async () => {
    setLoading(true);
    try {
      const [expList, assetList] = await Promise.all([getExpenses(), getAssets()]);
      setExpenses(expList);
      setAssets(assetList);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([getExpenses(), getAssets()])
      .then(([expList, assetList]) => {
        if (!cancelled) {
          setExpenses(expList);
          setAssets(assetList);
        }
      })
      .catch(() => {
        /* ignore */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const cents = Math.round(parseFloat(expAmount) * 100);
    if (isNaN(cents) || cents <= 0) return;
    await createExpense({
      amount_cents: cents,
      category: expCat,
      provider: expProv,
      description: expDesc,
    });
    setExpAmount("");
    setExpProv("");
    setExpDesc("");
    loadData();
    onRefresh();
  };

  const handleDeleteExpense = async (id: string) => {
    await deleteExpense(id);
    loadData();
    onRefresh();
  };

  const handleAddAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    const costCents = Math.round(parseFloat(assetCost) * 100);
    const ratePct = parseFloat(assetRate);
    if (!assetName || isNaN(costCents) || costCents <= 0 || isNaN(ratePct)) return;
    await createAsset({
      name: assetName,
      initial_cost_cents: costCents,
      annual_depreciation_rate_pct: ratePct,
      purchase_date: assetDate,
      description: assetDesc,
    });
    setAssetName("");
    setAssetCost("");
    setAssetDesc("");
    loadData();
    onRefresh();
  };

  const handleDeleteAsset = async (id: string) => {
    await deleteAsset(id);
    loadData();
    onRefresh();
  };

  return (
    <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-4">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
        <h3 className="font-mono text-sm font-bold uppercase tracking-wider text-[var(--text-primary)]">
          Gestión de Gastos Operativos & Amortización de Activos
        </h3>
        <div className="flex gap-2">
          <button
            onClick={() => setActiveTab("expenses")}
            className={`px-3 py-1 rounded font-mono text-xs font-bold ${
              activeTab === "expenses"
                ? "bg-[var(--accent-cyan)] text-[var(--bg-deep)]"
                : "bg-[var(--bg-deep)] text-[var(--text-muted)]"
            }`}
          >
            Gastos Manuales
          </button>
          <button
            onClick={() => setActiveTab("assets")}
            className={`px-3 py-1 rounded font-mono text-xs font-bold ${
              activeTab === "assets"
                ? "bg-[var(--accent-cyan)] text-[var(--bg-deep)]"
                : "bg-[var(--bg-deep)] text-[var(--text-muted)]"
            }`}
          >
            Activos Amortizables
          </button>
        </div>
      </div>

      {activeTab === "expenses" && (
        <div className="space-y-4">
          {canWrite && (
            <form onSubmit={handleAddExpense} className="grid gap-3 sm:grid-cols-5 text-xs font-mono">
              <input
                type="number"
                placeholder="Monto ($ USD)"
                value={expAmount}
                onChange={(e) => setExpAmount(e.target.value)}
                required
                step="0.01"
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <select
                value={expCat}
                onChange={(e) => setExpCat(e.target.value as any)}
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              >
                <option value="hosting">Hosting / Cloud</option>
                <option value="marketing">Marketing / Ads</option>
                <option value="hardware">Hardware / Equipos</option>
                <option value="software">SaaS / Licencias</option>
                <option value="salaries">Salarios / Honorarios</option>
                <option value="ai_cogs">APIs IA (COGS)</option>
                <option value="other">Otro</option>
              </select>
              <input
                type="text"
                placeholder="Proveedor / Motivo"
                value={expProv}
                onChange={(e) => setExpProv(e.target.value)}
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <input
                type="text"
                placeholder="Descripción / Detalle"
                value={expDesc}
                onChange={(e) => setExpDesc(e.target.value)}
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <button
                type="submit"
                className="btn-cyber flex items-center justify-center gap-1 font-bold uppercase tracking-wider text-[10px]"
              >
                <Plus className="h-3 w-3" /> Añadir Gasto
              </button>
            </form>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] uppercase">
                  <th className="p-2">Fecha</th>
                  <th className="p-2">Monto</th>
                  <th className="p-2">Categoría</th>
                  <th className="p-2">Proveedor</th>
                  <th className="p-2">Descripción</th>
                  {canWrite && <th className="p-2 text-right">Acción</th>}
                </tr>
              </thead>
              <tbody>
                {expenses.length === 0 ? (
                  <tr>
                    <td colSpan={canWrite ? 6 : 5} className="p-4 text-center text-[var(--text-muted)]">
                      No hay gastos manuales registrados.
                    </td>
                  </tr>
                ) : (
                  expenses.map((exp) => (
                    <tr key={exp.id} className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-deep)]">
                      <td className="p-2">{exp.expense_date}</td>
                      <td className="p-2 font-bold text-[var(--accent-red)]">{formatCredits(exp.amount_cents)}</td>
                      <td className="p-2 uppercase text-[var(--accent-cyan)]">{exp.category}</td>
                      <td className="p-2">{exp.provider || "—"}</td>
                      <td className="p-2 text-[var(--text-muted)]">{exp.description || "—"}</td>
                      {canWrite && (
                        <td className="p-2 text-right">
                          <button
                            onClick={() => handleDeleteExpense(exp.id)}
                            className="text-[var(--accent-red)] hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === "assets" && (
        <div className="space-y-4">
          {canWrite && (
            <form onSubmit={handleAddAsset} className="grid gap-3 sm:grid-cols-6 text-xs font-mono">
              <input
                type="text"
                placeholder="Nombre del Activo (ej. PC i9)"
                value={assetName}
                onChange={(e) => setAssetName(e.target.value)}
                required
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <input
                type="number"
                placeholder="Costo Compra ($ USD)"
                value={assetCost}
                onChange={(e) => setAssetCost(e.target.value)}
                required
                step="0.01"
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <input
                type="number"
                placeholder="Ritmo Amortiz %/Año (ej. 30)"
                value={assetRate}
                onChange={(e) => setAssetRate(e.target.value)}
                required
                step="1"
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <input
                type="date"
                value={assetDate}
                onChange={(e) => setAssetDate(e.target.value)}
                required
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <input
                type="text"
                placeholder="Descripción / Notas"
                value={assetDesc}
                onChange={(e) => setAssetDesc(e.target.value)}
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-3 py-1.5 text-[var(--text-primary)]"
              />
              <button
                type="submit"
                className="btn-cyber flex items-center justify-center gap-1 font-bold uppercase tracking-wider text-[10px]"
              >
                <Plus className="h-3 w-3" /> Registrar Activo
              </button>
            </form>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] uppercase">
                  <th className="p-2">Activo</th>
                  <th className="p-2">Fecha Compra</th>
                  <th className="p-2">Costo Original</th>
                  <th className="p-2">Tasa Amortiz./Año</th>
                  <th className="p-2">Impacto Mensual</th>
                  {canWrite && <th className="p-2 text-right">Acción</th>}
                </tr>
              </thead>
              <tbody>
                {assets.length === 0 ? (
                  <tr>
                    <td colSpan={canWrite ? 6 : 5} className="p-4 text-center text-[var(--text-muted)]">
                      No hay activos amortizables registrados.
                    </td>
                  </tr>
                ) : (
                  assets.map((asset) => {
                    const monthlyDep = Math.round(
                      (asset.initial_cost_cents * (asset.annual_depreciation_rate_pct / 100)) / 12
                    );
                    return (
                      <tr key={asset.id} className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-deep)]">
                        <td className="p-2 font-bold text-[var(--text-primary)]">{asset.name}</td>
                        <td className="p-2 text-[var(--text-muted)]">{asset.purchase_date}</td>
                        <td className="p-2 font-bold">{formatCredits(asset.initial_cost_cents)}</td>
                        <td className="p-2 text-[var(--accent-yellow)]">{asset.annual_depreciation_rate_pct}% / año</td>
                        <td className="p-2 font-bold text-[var(--accent-red)]">-{formatCredits(monthlyDep)}/mes</td>
                        {canWrite && (
                          <td className="p-2 text-right">
                            <button
                              onClick={() => handleDeleteAsset(asset.id)}
                              className="text-[var(--accent-red)] hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

type AdminGateState = "unauthenticated" | "mfa_required" | "forbidden";

interface EnrolledTotpFactor {
  factorId: string;
  qrCode: string;
  secret: string;
}

function AdminAuthGate({
  state,
  onMfaVerified,
}: {
  state: AdminGateState;
  onMfaVerified: () => Promise<void>;
}) {
  const { t } = useLanguage();
  const [factorsLoading, setFactorsLoading] = useState(state === "mfa_required");
  const [verifiedFactorId, setVerifiedFactorId] = useState<string | null>(null);
  const [enrolled, setEnrolled] = useState<EnrolledTotpFactor | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  useEffect(() => {
    if (state !== "mfa_required") return;
    let cancelled = false;

    const loadFactors = async () => {
      setFactorsLoading(true);
      setMfaError(null);
      try {
        const { data, error } = await supabase.auth.mfa.listFactors();
        if (cancelled) return;
        if (error) {
          setMfaError(error.message || t("admin.gateMfaError"));
          return;
        }
        const verifiedTotp = data?.totp?.find((f) => f.status === "verified");
        setVerifiedFactorId(verifiedTotp?.id ?? null);
      } catch (err) {
        if (!cancelled) {
          setMfaError(err instanceof Error ? err.message : t("admin.gateMfaError"));
        }
      } finally {
        if (!cancelled) setFactorsLoading(false);
      }
    };

    loadFactors();
    return () => {
      cancelled = true;
    };
  }, [state, t]);

  const handleEnroll = async () => {
    setEnrolling(true);
    setMfaError(null);
    try {
      const { data: existing } = await supabase.auth.mfa.listFactors();
      const unverifiedTotp = (existing?.all ?? []).filter(
        (f) => f.factor_type === "totp" && f.status !== "verified",
      );
      for (const stale of unverifiedTotp) {
        await supabase.auth.mfa.unenroll({ factorId: stale.id });
      }

      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "Solertis Admin",
      });
      if (error || !data?.totp) {
        setMfaError(error?.message || t("admin.gateMfaError"));
        return;
      }
      setEnrolled({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
      });
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : t("admin.gateMfaError"));
    } finally {
      setEnrolling(false);
    }
  };

  const handleCopySecret = async () => {
    if (!enrolled?.secret || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(enrolled.secret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      /* ignore clipboard error */
    }
  };

  const activeFactorId = verifiedFactorId ?? enrolled?.factorId ?? null;

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFactorId) return;
    const cleanCode = totpCode.replace(/\D/g, "").slice(0, 6);
    if (cleanCode.length !== 6) {
      setMfaError(t("admin.gateMfaInvalidCode"));
      return;
    }

    setVerifying(true);
    setMfaError(null);
    try {
      const { data, error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: activeFactorId,
        code: cleanCode,
      });
      if (error) {
        setMfaError(error.message || t("admin.gateMfaError"));
        return;
      }

      if (data?.access_token) {
        await syncAuthSession(data.access_token, data.expires_in);
      } else {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData.session?.access_token) {
          await syncAuthSession(
            sessionData.session.access_token,
            sessionData.session.expires_in,
          );
        }
      }

      await onMfaVerified();
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : t("admin.gateMfaError"));
    } finally {
      setVerifying(false);
    }
  };

  if (state === "unauthenticated") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)] p-4">
        <div
          data-testid="admin-gate-unauthenticated"
          className="w-full max-w-md rounded-xl border border-[var(--accent-cyan)]/40 bg-[var(--bg-card)] p-6 shadow-2xl space-y-6 text-center"
        >
          <div className="space-y-2">
            <div className="inline-flex p-3 rounded-full bg-[var(--accent-cyan)]/10 text-[var(--accent-cyan)]">
              <Lock className="h-8 w-8" />
            </div>
            <h2 className="font-mono text-xl font-bold uppercase tracking-wider text-[var(--text-primary)]">
              {t("admin.gateUnauthTitle")}
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {t("admin.gateUnauthDesc")}
            </p>
          </div>

          <Link
            href="/"
            className="btn-cyber w-full py-3 text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2"
          >
            <LogIn className="h-4 w-4" />
            {t("admin.gateSignInCta")}
          </Link>
        </div>
      </div>
    );
  }

  if (state === "forbidden") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)] p-4">
        <div
          data-testid="admin-gate-forbidden"
          className="w-full max-w-md rounded-xl border border-[var(--accent-red)]/50 bg-[var(--bg-card)] p-6 shadow-2xl space-y-6 text-center"
        >
          <div className="space-y-2">
            <div className="inline-flex p-3 rounded-full bg-[var(--accent-red)]/10 text-[var(--accent-red)]">
              <ShieldAlert className="h-8 w-8" />
            </div>
            <h2 className="font-mono text-xl font-bold uppercase tracking-wider text-[var(--accent-red)]">
              {t("admin.gateForbiddenTitle")}
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {t("admin.gateForbiddenDesc")}
            </p>
          </div>

          <Link
            href="/"
            className="btn-cyber w-full py-3 text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2"
          >
            {t("admin.gateBackHome")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)] p-4">
      <div
        data-testid="admin-gate-mfa"
        className="w-full max-w-md rounded-xl border border-[var(--accent-cyan)]/40 bg-[var(--bg-card)] p-6 shadow-2xl space-y-6"
      >
        <div className="text-center space-y-2">
          <div className="inline-flex p-3 rounded-full bg-[var(--accent-cyan)]/10 text-[var(--accent-cyan)]">
            <KeyRound className="h-8 w-8" />
          </div>
          <h2 className="font-mono text-xl font-bold uppercase tracking-wider text-[var(--text-primary)]">
            {t("admin.gateMfaTitle")}
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            {t("admin.gateMfaDesc")}
          </p>
        </div>

        {factorsLoading ? (
          <div className="flex justify-center py-6">
            <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
          </div>
        ) : (
          <div className="space-y-5">
            {!verifiedFactorId && !enrolled && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-deep)] p-4 space-y-3 text-center">
                <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--accent-cyan)]">
                  {t("admin.gateMfaEnrollTitle")}
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  {t("admin.gateMfaEnrollDesc")}
                </p>
                <button
                  type="button"
                  onClick={handleEnroll}
                  disabled={enrolling}
                  className="btn-cyber w-full py-2.5 text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {enrolling ? t("admin.gateMfaEnrolling") : t("admin.gateMfaEnrollCta")}
                </button>
              </div>
            )}

            {enrolled && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-deep)] p-4 space-y-3">
                <div className="flex justify-center">
                  <img
                    src={enrolled.qrCode}
                    alt={t("admin.gateMfaQrAlt")}
                    className="h-44 w-44 rounded bg-white p-2"
                  />
                </div>
                <div className="space-y-1">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                    {t("admin.gateMfaSecretLabel")}
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 break-all rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-xs text-[var(--accent-cyan)]">
                      {enrolled.secret}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopySecret}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-[10px] uppercase text-[var(--text-primary)] hover:border-[var(--accent-cyan)]"
                    >
                      {copiedSecret ? (
                        <>
                          <Check className="h-3 w-3 text-[var(--accent-green)]" />
                          {t("admin.gateMfaCopied")}
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          {t("admin.gateMfaCopySecret")}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {activeFactorId && (
              <form onSubmit={handleVerifyTotp} className="space-y-4 font-mono text-sm">
                <div className="space-y-1.5">
                  <label
                    htmlFor="admin-totp-code"
                    className="block text-xs uppercase tracking-wider text-[var(--text-muted)]"
                  >
                    {t("admin.gateMfaCodeLabel")}
                  </label>
                  <input
                    id="admin-totp-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    pattern="[0-9]{6}"
                    placeholder={t("admin.gateMfaCodePlaceholder")}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    autoFocus
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-deep)] px-4 py-2.5 text-center text-lg tracking-[0.4em] text-[var(--text-primary)] focus:border-[var(--accent-cyan)] focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={verifying || totpCode.length !== 6}
                  className="btn-cyber w-full py-3 text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {verifying ? t("admin.gateMfaVerifying") : t("admin.gateMfaVerifyCta")}
                </button>
              </form>
            )}

            {mfaError && (
              <p role="alert" className="text-center font-mono text-xs text-[var(--accent-red)]">
                {mfaError}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function GMVChart({ monthly }: { monthly: FullDashboard["gmv"] }) {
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
            key={`${m.month}-${(m as any).stream || (m as any).resource_type || ''}`}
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

function CostsByProvider({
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
        <p className="text-xs text-[var(--text-muted)]">
          {t("admin.noCosts")}
        </p>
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

function KPITable({ kpis }: { kpis: FullDashboard["kpis"] }) {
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
              key={`${k.month}-${(k as any).resource_type || 'kpi'}`}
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

function DefaultProjectionCard({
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
            {formatCredits(projection.monthly_net_burn_cents)}{t("admin.perMonth")}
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

export default function AdminPage() {
  const { loading: authLoading } = useAuth();
  const { t, lang } = useLanguage();
  const locale = lang === "zh" ? "zh-CN" : lang === "pt" ? "pt-BR" : lang;

  const [authenticated, setAuthenticated] = useState(false);
  const [gateState, setGateState] = useState<AdminGateState>("unauthenticated");
  const [adminRole, setAdminRole] = useState<AdminRole>("AUDITOR");
  const [treasuryVersion, setTreasuryVersion] = useState<number | undefined>(undefined);
  const [treasuryConflict, setTreasuryConflict] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<FullDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canWrite = adminRole === "SUPER_ADMIN" || adminRole === "FINANCE";

  const fetchDashboardData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setTreasuryConflict(null);
    try {
      const [data, treasury] = await Promise.all([
        getFullDashboard(),
        getTreasury().catch(() => null),
      ]);
      setDashboard(data);
      if (treasury && typeof treasury.version === "number") {
        setTreasuryVersion(treasury.version);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("admin.loadError"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const checkAdminSession = useCallback(async () => {
    setLoading(true);
    setError(null);

    if (!getJwt()) {
      setAuthenticated(false);
      setGateState("unauthenticated");
      setLoading(false);
      return;
    }

    try {
      const jwtResult = await verifyAdminSession();
      if (jwtResult.success) {
        setAdminRole(jwtResult.role ?? "AUDITOR");
        setAuthenticated(true);
        await fetchDashboardData();
        return;
      }
      setAuthenticated(false);
      setGateState("forbidden");
      setLoading(false);
    } catch (err) {
      setAuthenticated(false);
      if (err instanceof ApiRequestError) {
        if (err.statusCode === 401) {
          setGateState("unauthenticated");
        } else if (err.statusCode === 403 && err.code === "MFA_REQUIRED") {
          setGateState("mfa_required");
        } else if (err.statusCode === 403) {
          setGateState("forbidden");
        } else {
          setError(err.message || t("admin.loadError"));
        }
      } else {
        setError(err instanceof Error ? err.message : t("admin.loadError"));
      }
      setLoading(false);
    }
  }, [fetchDashboardData, t]);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) {
        void checkAdminSession();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [authLoading, checkAdminSession]);

  const handleUpdateTreasury = async (cents: number) => {
    if (!canWrite) return;
    setTreasuryConflict(null);
    try {
      const updated = await updateTreasury(cents, treasuryVersion);
      if (typeof updated.version === "number") {
        setTreasuryVersion(updated.version);
      }
      await fetchDashboardData();
    } catch (err) {
      if (err instanceof ApiRequestError && err.statusCode === 409) {
        setTreasuryConflict(t("admin.treasuryConflict"));
        return;
      }
      setError(err instanceof Error ? err.message : t("admin.loadError"));
    }
  };

  if (authLoading || (loading && !authenticated && !error)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
      </div>
    );
  }

  if (!authenticated && !error) {
    return <AdminAuthGate state={gateState} onMfaVerified={checkAdminSession} />;
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)] p-4">
        <div className="text-center space-y-4">
          <div className="font-mono text-sm text-[var(--accent-red)]">{error}</div>
          <button
            onClick={authenticated ? fetchDashboardData : checkAdminSession}
            className="btn-cyber text-xs px-4 py-2 uppercase font-bold"
          >
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  if (!dashboard) return null;

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      {/* Header */}
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-6 py-4">
        <div className="mx-auto flex max-w-7xl items-center justify-between">
          <div>
            <h1 className="font-mono text-lg font-bold tracking-wider text-[var(--text-primary)]">
              {t("admin.title")}
            </h1>
            <p className="text-xs text-[var(--text-muted)]">
              {t("admin.subtitle")}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <AdminRoleBadge role={adminRole} />
            <span className="font-mono text-xs text-[var(--text-muted)]">
              {new Date(dashboard.snapshot.date).toLocaleString(locale)}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-6">
        {/* Snapshot */}
        <SnapshotGrid snapshot={dashboard.snapshot} />

        {/* Startup Unit Economics & Metrics */}
        {dashboard.startup_metrics && (
          <StartupMetricsGrid
            metrics={dashboard.startup_metrics}
            canWrite={canWrite}
            treasuryConflict={treasuryConflict}
            onReloadConflict={fetchDashboardData}
            onUpdateCash={handleUpdateTreasury}
          />
        )}

        {/* Gastos Manuales y Amortizaciones */}
        <ExpensesAndAssetsPanel onRefresh={fetchDashboardData} canWrite={canWrite} />

        {/* GMV + Costs */}
        <div className="grid gap-6 lg:grid-cols-2">
          <GMVChart monthly={dashboard.gmv} />
          <CostsByProvider costs={dashboard.costs} />
        </div>

        {/* Default Projection + Escrow */}
        <div className="grid gap-6 lg:grid-cols-2">
          <DefaultProjectionCard projection={dashboard.default_projection} />
          <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
            <h3 className="mb-3 font-mono text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("admin.escrowHealth")}
            </h3>
            <div className="space-y-2 font-mono text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{t("admin.totalEscrows")}</span>
                <span className="text-[var(--text-primary)]">
                  {dashboard.escrow_health.total}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{t("admin.settled")}</span>
                <span className="text-[var(--accent-green)]">
                  {dashboard.escrow_health.settled}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{t("admin.expiredRefunded")}</span>
                <span className="text-[var(--accent-red)]">
                  {dashboard.escrow_health.expired}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{t("admin.successRate")}</span>
                <span
                  className={`${
                    dashboard.escrow_health.success_rate_pct > 95
                      ? "text-[var(--accent-green)]"
                      : "text-[var(--accent-red)]"
                  }`}
                >
                  {dashboard.escrow_health.success_rate_pct}%
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Behavioral Analytics — Microsoft Clarity */}
        <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="font-mono text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t("admin.clarity")}
              </h3>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {t("admin.clarityDesc")}
              </p>
            </div>
            <a
              href="https://clarity.microsoft.com/projects/view"
              target="_blank"
              rel="noopener noreferrer"
              className="btn-cyber inline-flex items-center gap-2 px-4 py-2 text-[10px] font-black uppercase tracking-widest"
            >
              {t("admin.openClarity")}
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        {/* KPIs Table */}
        <KPITable kpis={dashboard.kpis} />
      </main>

      <Footer />
    </div>
  );
}
