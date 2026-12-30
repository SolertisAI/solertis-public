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
} from "lucide-react";
import { Footer } from "@/components/openrag/Footer";
import {
  formatCredits,
  AdminRoleBadge,
  SnapshotGrid,
  StartupMetricsGrid,
  GMVChart,
  CostsByProvider,
  KPITable,
  DefaultProjectionCard,
} from "@/components/admin";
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
  type ExpenseItem,
  type AssetItem,
} from "@/services/adminService";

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
