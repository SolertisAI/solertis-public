#!/usr/bin/env node
/**
 * neo4j-query.cjs — Fallback por Bolt para consultar Neo4j usando el driver
 * instalado en backend/node_modules (la misma vía que usa la aplicación).
 *
 * Uso:
 *   node backend/scripts/neo4j-query.cjs '<cypher>' [--params '{"k":"v"}']
 *
 * Lee NEO4J_URI / NEO4J_USER / NEO4J_PASSWORD / NEO4J_DATABASE de backend/.env.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ENV_FILE = path.join(__dirname, '..', '.env');

function loadEnv(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[m[1]] = v;
  }
  return env;
}

const env = loadEnv(ENV_FILE);

const stmt = process.argv[2];
const pi = process.argv.indexOf('--params');
const params = pi > -1 && process.argv[pi + 1] ? JSON.parse(process.argv[pi + 1]) : {};

if (!stmt) {
  console.error('Uso: node backend/scripts/neo4j-query.cjs "<cypher>" [--params \'{"k":"v"}\']');
  process.exit(1);
}
if (!env.NEO4J_URI || !env.NEO4J_USER || !env.NEO4J_PASSWORD) {
  console.error('Faltan NEO4J_URI / NEO4J_USER / NEO4J_PASSWORD en backend/.env');
  process.exit(1);
}

const neo4j = require('neo4j-driver');
// En AuraDB la base de datos es el subdominio de la URI (no "neo4j").
const database = env.NEO4J_DATABASE || (env.NEO4J_URI.match(/:\/\/([^.]+)\./) || [])[1] || 'neo4j';

(async () => {
  const driver = neo4j.driver(env.NEO4J_URI, neo4j.auth.basic(env.NEO4J_USER, env.NEO4J_PASSWORD));
  const session = driver.session({ database });
  try {
    const result = await session.run(stmt, params);
    const fields = result.records.length ? result.records[0].keys : [];
    const rows = result.records.map((r) => r.toObject());
    console.log(JSON.stringify({ database, fields, rowCount: rows.length, rows }, null, 2));
  } finally {
    await session.close();
    await driver.close();
  }
})().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
