'use strict';

/**
 * @file auraHeartbeatCron.js
 * @description Cron liviano (cada 48 horas) que ejecuta una escritura mínima
 *   `MERGE (h:Heartbeat {id: 1}) SET h.last_ping = datetime()` sobre la instancia
 *   `aura_personal` para evitar el pausado automático de Neo4j AuraDB Free tras 72 hs
 *   sin operaciones de escritura (§1.1 del Plan).
 */

const { neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');
const Neo4jHelper = require('../services/Neo4jHelper');
const defaultLogger = require('../lib/logger');

const DEFAULT_HEARTBEAT_INTERVAL_MS = Number(process.env.AURA_HEARTBEAT_INTERVAL_MS) || 36 * 60 * 60 * 1000;
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

class AuraHeartbeatCron {
  constructor(deps = {}) {
    this.router = deps.router || neo4jTenantRouter;
    this.neo4jHelper = deps.neo4jHelper || Neo4jHelper;
    this.logger = deps.logger || defaultLogger;
    this.intervalMs = deps.intervalMs || DEFAULT_HEARTBEAT_INTERVAL_MS;
    this._timer = null;
    this.lastStatus = null;
  }

  /**
   * Ejecuta un ping de escritura idempotente sobre `aura_personal`.
   */
  async ping() {
    let creds;
    try {
      creds = this.router.getAuraPersonalCredentials();
    } catch (cfgErr) {
      this.lastStatus = { ok: false, skipped: true, reason: cfgErr.message, at: new Date().toISOString() };
      return this.lastStatus;
    }

    let conn;
    try {
      if (typeof this.neo4jHelper.verifyConnection === 'function') {
        await this.neo4jHelper.verifyConnection(creds, 3, 4000);
      }
      conn = this.neo4jHelper.createConnection(creds);
      const res = await conn.session.run(
        'MERGE (h:Heartbeat {id: 1}) SET h.last_ping = datetime(), h.pings = coalesce(h.pings, 0) + 1, h.source = "solertis-heartbeat" RETURN toString(h.last_ping) AS lastPing, h.pings AS pings',
        {},
        { timeout: 15000 }
      );
      const record = res?.records?.[0];
      const lastPing = record?.get?.('lastPing') || new Date().toISOString();
      const rawPings = record?.get?.('pings');
      const pings = typeof rawPings?.toNumber === 'function' ? rawPings.toNumber() : Number(rawPings || 1);
      this.lastStatus = { ok: true, lastPing, pings, uri: creds.uri, at: new Date().toISOString() };
      this.logger.info({ lastPing, pings, uri: creds.uri }, '[AuraHeartbeatCron] Escritura keep-alive en aura_personal exitosa');
      return this.lastStatus;
    } catch (err) {
      this.lastStatus = { ok: false, error: err.message, at: new Date().toISOString() };
      this.logger.warn(
        { err: err.message },
        '[AuraHeartbeatCron] No se pudo completar ping en aura_personal (¿instancia pausada en consola Aura?)'
      );
      return this.lastStatus;
    } finally {
      if (conn) {
        await this.neo4jHelper.closeConnection(conn);
      }
    }
  }

  start() {
    if (this._timer) return;
    // Ping inicial diferido 45s para no bloquear el boot de Express
    const bootTimeout = setTimeout(() => {
      this.ping().catch(() => {});
    }, 45000);
    if (typeof bootTimeout.unref === 'function') bootTimeout.unref();

    this._timer = setInterval(() => {
      this.ping().catch(() => {});
    }, this.intervalMs);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

const auraHeartbeatCron = new AuraHeartbeatCron();

module.exports = {
  AuraHeartbeatCron,
  auraHeartbeatCron,
  FORTY_EIGHT_HOURS_MS,
};
