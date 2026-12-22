#!/usr/bin/env node
'use strict';

/**
 * @file aura_heartbeat_ping.js
 * @description Script autónomo de keep-alive para Neo4j AuraDB Free (`aura_personal`).
 *   Ejecuta una escritura mínima idempotente (`MERGE (h:Heartbeat {id: 1})`) para
 *   impedir tanto la pausa automática tras 72 hs sin escrituras como la destrucción
 *   definitiva tras 30 días de inactividad en Neo4j AuraDB Free.
 *
 *   Invocable desde:
 *     - systemd --user timer local (`Persistent=true`)
 *     - GitHub Actions (`.github/workflows/aura-heartbeat.yml`)
 *     - Render Cron / CLI manual (`npm run aura:heartbeat`)
 */

const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { auraHeartbeatCron } = require('../cron/auraHeartbeatCron');
const Neo4jHelper = require('../services/Neo4jHelper');

async function main() {
  const result = await auraHeartbeatCron.ping();
  try {
    if (typeof Neo4jHelper.closeAllDrivers === 'function') {
      await Neo4jHelper.closeAllDrivers();
    }
  } catch (_) {
    // ignore cleanup errors
  }

  if (!result.ok) {
    console.error('[aura_heartbeat_ping] Falló el keep-alive:', JSON.stringify(result));
    process.exit(1);
  }

  console.log('[aura_heartbeat_ping] Keep-alive exitoso:', JSON.stringify(result));
  process.exit(0);
}

main().catch((err) => {
  console.error('[aura_heartbeat_ping] Error inesperado:', err.message);
  process.exit(1);
});
