import { apiRequest } from "./apiClient";

export interface MonthlyRevenue {
  month: string;
  stream: string;
  transaction_count: number;
  total_amount_cents: number;
  total_platform_fee_cents: number;
  unique_users: number;
}

export interface Snapshot {
  date: string;
  gmv_cents: number;
  mrr_cents: number;
  arr_cents: number;
  take_rate_pct: number;
  net_burn_cents: number;
  escrow_success_rate_pct: number;
  operational_costs_cents: number;
  verdict: string;
}

export interface PlatformKPI {
  month: string;
  paying_users: number;
  active_creators: number;
  active_consumers: number;
  liquidity_ratio: number | null;
  chat_gmv_cents: number;
  deposits_cents: number;
  chat_transactions: number;
  total_platform_fee_cents: number;
  take_rate_pct: number | null;
}

export interface StartupMetrics {
  cac_cents: number;
  ltv_cents: number;
  ltv_cac_ratio: number;
  ltv_health: "green" | "yellow" | "red";
  churn_rate_pct: number;
  gross_margin_pct: number;
  cash_balance_cents: number;
  monthly_net_burn_cents: number;
  runway_months: number | "profitable";
  runway_health: "green" | "yellow" | "red";
}

export interface ExpenseItem {
  id: string;
  amount_cents: number;
  category: "hosting" | "hardware" | "software" | "marketing" | "salaries" | "ai_cogs" | "other";
  provider?: string | null;
  description?: string | null;
  expense_date: string;
  created_at?: string;
}

export interface AssetItem {
  id: string;
  name: string;
  initial_cost_cents: number;
  annual_depreciation_rate_pct: number;
  purchase_date: string;
  description?: string | null;
  created_at?: string;
}

export type AdminRole = "SUPER_ADMIN" | "FINANCE" | "AUDITOR";

export interface AdminAuthVerifyResponse {
  success: boolean;
  role?: AdminRole;
  email?: string;
  userId?: string;
  message?: string;
}

export interface TreasuryResponse {
  id: number;
  cash_balance_cents: number;
  version?: number;
  updated_at: string;
}

export interface FullDashboard {
  snapshot: Snapshot;
  gmv: MonthlyRevenue[];
  kpis: PlatformKPI[];
  take_rate: {
    period_months: number;
    total_gmv_cents: number;
    total_platform_fee_cents: number;
    take_rate_pct: number;
  };
  liquidity: PlatformKPI[];
  escrow_health: {
    total: number;
    settled: number;
    expired: number;
    success_rate_pct: number;
    period_months: number;
  };
  burn_rate: {
    avg_monthly_cost_cents: number;
    avg_monthly_revenue_cents: number;
    net_burn_cents: number;
    months_of_data: number;
  };
  default_projection: {
    verdict: string;
    monthly_net_burn_cents: number;
    estimated_monthly_growth_rate_pct: number;
    months_to_profitability_at_current_growth: number | string;
    note: string;
  };
  costs: {
    total_cents: number;
    by_provider: Record<string, { total_cents: number; items: any[] }>;
    items: any[];
  };
  startup_metrics?: StartupMetrics;
}

/**
 * Verifica acceso admin mediante JWT + AAL2 (tabla `admin_roles`, DT8).
 * Retorna `{ success, role, email, userId }` o propaga `ApiRequestError`
 * (incluyendo 401, 403 `MFA_REQUIRED`, y 403 `INSUFFICIENT_ADMIN_ROLE`).
 */
export async function verifyAdminSession(): Promise<AdminAuthVerifyResponse> {
  const res = await apiRequest<AdminAuthVerifyResponse>("/admin/auth/verify", {
    method: "POST",
  });
  return {
    success: Boolean(res?.success),
    role: res?.role,
    email: res?.email,
    userId: res?.userId,
    message: res?.message,
  };
}

export async function getFullDashboard(): Promise<FullDashboard> {
  return apiRequest<FullDashboard>("/admin/dashboard");
}

export async function getTreasury(): Promise<TreasuryResponse> {
  return apiRequest<TreasuryResponse>("/admin/treasury");
}

export async function updateTreasury(
  cash_balance_cents: number,
  expected_version?: number,
  reason?: string,
): Promise<TreasuryResponse> {
  const body: Record<string, unknown> = { cash_balance_cents };
  if (expected_version !== undefined) {
    body.expected_version = expected_version;
  }
  if (reason) {
    body.reason = reason;
  }
  return apiRequest<TreasuryResponse>("/admin/treasury", {
    method: "POST",
    body,
  });
}

export async function getExpenses(): Promise<ExpenseItem[]> {
  return apiRequest<ExpenseItem[]>("/admin/expenses");
}

export async function createExpense(data: {
  amount_cents: number;
  category: string;
  provider?: string;
  description?: string;
  expense_date?: string;
}): Promise<ExpenseItem> {
  return apiRequest<ExpenseItem>("/admin/expenses", {
    method: "POST",
    body: data,
  });
}

export async function deleteExpense(id: string): Promise<{ success: boolean }> {
  return apiRequest<{ success: boolean }>(`/admin/expenses/${id}`, {
    method: "DELETE",
  });
}

export async function getAssets(): Promise<AssetItem[]> {
  return apiRequest<AssetItem[]>("/admin/assets");
}

export async function createAsset(data: {
  name: string;
  initial_cost_cents: number;
  annual_depreciation_rate_pct: number;
  purchase_date: string;
  description?: string;
}): Promise<AssetItem> {
  return apiRequest<AssetItem>("/admin/assets", {
    method: "POST",
    body: data,
  });
}

export async function deleteAsset(id: string): Promise<{ success: boolean }> {
  return apiRequest<{ success: boolean }>(`/admin/assets/${id}`, {
    method: "DELETE",
  });
}
