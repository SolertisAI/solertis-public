const logger = require('../../../lib/logger');

/**
 * Render Billing Adapter
 *
 * Fuente: https://dashboard.render.com/billing
 * API: https://api.render.com/v1/billing
 *
 * TODO: Implementar cuando tengamos acceso API.
 * Auth: Render API Key desde Dashboard > Account Settings > API Keys.
 */

class RenderBillingAdapter {
  static get provider() { return 'render'; }

  constructor(options = {}) {
    this.apiKey = options.apiKey || process.env.RENDER_BILLING_API_KEY;
    this.baseUrl = 'https://api.render.com/v1';
  }

  async fetchBilling(period) {
    if (!this.apiKey) {
      logger.warn('RenderBillingAdapter: no API key configured, returning empty');
      return [];
    }

    // TODO: Implementar fetch de billing
    // const res = await fetch(
    //   `${this.baseUrl}/billing/invoices`,
    //   { headers: { Authorization: `Bearer ${this.apiKey}` } }
    // );
    // const data = await res.json();
    // const invoice = data.invoices.find(i => {
    //   const d = new Date(i.period_end);
    //   return d.getUTCFullYear() === period.year && d.getUTCMonth() + 1 === period.month;
    // });
    // if (!invoice) return [];
    // return [{
    //   service: 'web_service',
    //   amount_cents: Math.round(invoice.total * 100),
    //   currency: 'USD',
    //   invoice_url: invoice.url,
    //   raw_data: invoice,
    // }];

    return [];
  }
}

module.exports = RenderBillingAdapter;
