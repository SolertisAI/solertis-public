const logger = require('../../../lib/logger');

/**
 * Supabase Billing Adapter
 *
 * Fuente: https://supabase.com/dashboard/org/<org>/billing
 * API: https://api.supabase.com/v1/projects/{ref}/billing
 *
 * TODO: Implementar cuando tengamos acceso a la API de facturación de Supabase.
 * Token de acceso: Personal Access Token desde Supabase Dashboard > Settings > API.
 */

function deriveProjectRefFromUrl(supabaseUrl) {
  if (!supabaseUrl) return null;
  try {
    const hostname = new URL(supabaseUrl).hostname;
    const ref = hostname.split('.')[0];
    return ref || null;
  } catch (_) {
    return null;
  }
}

class SupabaseBillingAdapter {
  static get provider() { return 'supabase'; }

  constructor(options = {}) {
    this.apiKey = options.apiKey || process.env.SUPABASE_BILLING_API_KEY;
    this.projectRef =
      options.projectRef ||
      process.env.SUPABASE_PROJECT_REF ||
      deriveProjectRefFromUrl(process.env.SUPABASE_URL);
    this.baseUrl = 'https://api.supabase.com';
  }

  async fetchBilling(period) {
    if (!this.apiKey) {
      logger.warn('SupabaseBillingAdapter: no API key configured, returning empty');
      return [];
    }

    // TODO: Implementar cuando la API de billing esté disponible
    // const res = await fetch(
    //   `${this.baseUrl}/v1/projects/${this.projectRef}/billing`,
    //   { headers: { Authorization: `Bearer ${this.apiKey}` } }
    // );
    // const data = await res.json();
    // return [{
    //   service: 'database',
    //   amount_cents: data.plan?.amount_due || 0,
    //   currency: 'USD',
    //   invoice_url: `https://supabase.com/dashboard/org/_/billing`,
    //   raw_data: data,
    // }];

    return [];
  }
}

module.exports = SupabaseBillingAdapter;
