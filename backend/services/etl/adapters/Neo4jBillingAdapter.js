const logger = require('../../../lib/logger');

/**
 * Neo4j AuraDB Billing Adapter
 *
 * Fuente: https://console.neo4j.io/billing
 * API: https://api.neo4j.io/v1/billing/usage
 *
 * TODO: Implementar cuando tengamos acceso API.
 * Auth: OAuth2 client_credentials desde console.neo4j.io > Account > API Keys.
 */

function deriveAuraInstanceId(uri) {
  if (!uri) return null;
  try {
    const normalized = String(uri).replace(/^neo4j\+s:\/\//i, 'https://').replace(/^bolt\+s:\/\//i, 'https://');
    const hostname = new URL(normalized).hostname;
    const id = hostname.split('.')[0];
    return id || null;
  } catch (_) {
    return null;
  }
}

class Neo4jBillingAdapter {
  static get provider() { return 'neo4j'; }

  constructor(options = {}) {
    this.clientId = options.clientId || process.env.NEO4J_BILLING_CLIENT_ID;
    this.clientSecret = options.clientSecret || process.env.NEO4J_BILLING_CLIENT_SECRET;
    this.instanceId =
      options.instanceId ||
      process.env.NEO4J_AURA_INSTANCE_ID ||
      process.env.AURA_INSTANCEID ||
      deriveAuraInstanceId(process.env.AURA_PERSONAL_NEO4J_URI || process.env.NEO4J_URI);
    this.baseUrl = 'https://api.neo4j.io/v1';
  }

  async _getToken() {
    // TODO: OAuth2 client_credentials grant
    return null;
  }

  async fetchBilling(period) {
    if (!this.clientId || !this.clientSecret) {
      logger.warn('Neo4jBillingAdapter: no credentials configured, returning empty');
      return [];
    }

    // TODO: Implementar autenticación y fetch de billing
    // const token = await this._getToken();
    // const res = await fetch(
    //   `${this.baseUrl}/billing/usage?instance=${this.instanceId}&month=${period.year}-${String(period.month).padStart(2, '0')}`,
    //   { headers: { Authorization: `Bearer ${token}` } }
    // );
    // const data = await res.json();
    // return [{
    //   service: 'aura_db',
    //   amount_cents: Math.round(data.total_amount * 100),
    //   currency: 'USD',
    //   invoice_url: `https://console.neo4j.io/billing`,
    //   raw_data: data,
    // }];

    return [];
  }
}

module.exports = Neo4jBillingAdapter;
