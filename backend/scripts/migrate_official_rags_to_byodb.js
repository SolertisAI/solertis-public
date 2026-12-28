#!/usr/bin/env node
'use strict';

/**
 * @file migrate_official_rags_to_byodb.js
 * @description Script administrativo puntual e idempotente para migrar cualquier nodo RAG
 *   legado con `storage_tier = 'aura_personal'` (los 4 nodos oficiales de lanzamiento)
 *   al modelo estándar `storage_tier = 'byodb'`, cifrando sus credenciales Neo4j y
 *   opcionalmente su API Key de inferencia/ingestión/evaluación en `rag_configs`
 *   exactamente igual que los nodos creados por cualquier usuario de la plataforma.
 *
 * Uso (Dry-Run seguro por defecto):
 *   MIGRATE_NEO4J_URI="neo4j+s://xxxx.databases.neo4j.io" \
 *   MIGRATE_NEO4J_PASSWORD="nuevo-password-rotado" \
 *   MIGRATE_DEEPSEEK_API_KEY="sk-nueva-api-key-deepseek" \
 *   node backend/scripts/migrate_official_rags_to_byodb.js
 *
 * Ejecutar cambios reales en Supabase + invalidar caché Redis:
 *   MIGRATE_NEO4J_URI="neo4j+s://xxxx.databases.neo4j.io" \
 *   MIGRATE_NEO4J_PASSWORD="nuevo-password-rotado" \
 *   MIGRATE_DEEPSEEK_API_KEY="sk-nueva-api-key-deepseek" \
 *   node backend/scripts/migrate_official_rags_to_byodb.js --commit
 */

const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const supabase = require('../lib/supabase');
const { keyVaultService } = require('../services/security/KeyVaultService');
const cryptoSvc = require('../lib/crypto');
const modelCrypto = require('../lib/modelCrypto');
const { neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');
const { redisCache } = require('../lib/redisCache');

const OFFICIAL_RAG_IDS = [
  'ciberseguridad',
  'jurisprudencia-tecnologica',
  'proteccion-de-datos',
  'inteligencia-militar',
];

async function main() {
  const commit = process.argv.includes('--commit');
  const neo4jUri = (process.env.MIGRATE_NEO4J_URI || '').trim();
  const neo4jUser = (process.env.MIGRATE_NEO4J_USER || 'neo4j').trim();
  const neo4jPassword = (process.env.MIGRATE_NEO4J_PASSWORD || '').trim();
  const neo4jDatabase = (process.env.MIGRATE_NEO4J_DATABASE || 'neo4j').trim();
  const deepseekKey = (process.env.MIGRATE_DEEPSEEK_API_KEY || '').trim();

  if (!neo4jUri || !neo4jPassword) {
    console.error(
      '❌ Debes definir MIGRATE_NEO4J_URI y MIGRATE_NEO4J_PASSWORD en la línea de comando antes de ejecutar.'
    );
    process.exit(1);
  }

  await keyVaultService.initialize({ bootstrapFromEnv: true });

  const { data: nodes, error } = await supabase
    .from('rag_nodes')
    .select('id, slug, title, storage_tier')
    .or(`storage_tier.eq.aura_personal,id.in.(${OFFICIAL_RAG_IDS.join(',')})`);

  if (error) {
    throw new Error(`Error consultando rag_nodes: ${error.message}`);
  }

  if (!nodes || nodes.length === 0) {
    console.log('ℹ️  No se encontraron nodos oficiales / aura_personal para migrar.');
    process.exit(0);
  }

  console.log(
    `[${commit ? 'COMMIT' : 'DRY-RUN'}] Encontrados ${nodes.length} nodo(s) para igualar a storage_tier='byodb':`
  );

  for (const node of nodes) {
    const { data: cfg, error: cfgErr } = await supabase
      .from('rag_configs')
      .select('rag_id, advanced')
      .eq('rag_id', node.id)
      .maybeSingle();

    if (cfgErr) {
      throw new Error(`Error leyendo rag_configs de ${node.id}: ${cfgErr.message}`);
    }

    const advanced = { ...(cfg?.advanced || {}), storageTier: 'byodb' };
    if (deepseekKey) {
      advanced.inferenceModel = modelCrypto.encryptModelApiKey({
        ...(modelCrypto.decryptModelApiKey(advanced.inferenceModel) || {}),
        provider: advanced.inferenceModel?.provider || 'deepseek',
        model: advanced.inferenceModel?.model || 'deepseek-chat',
        temperature: advanced.inferenceModel?.temperature ?? 0.2,
        apiKey: deepseekKey,
      });
      advanced.ingestionModel = modelCrypto.encryptModelApiKey({
        ...(modelCrypto.decryptModelApiKey(advanced.ingestionModel) || {}),
        provider: advanced.ingestionModel?.provider || 'deepseek',
        model: advanced.ingestionModel?.model || 'deepseek-chat',
        temperature: advanced.ingestionModel?.temperature ?? 0.0,
        apiKey: deepseekKey,
      });
      advanced.judgeModel = {
        ...(advanced.judgeModel || {}),
        provider: advanced.judgeModel?.provider || 'deepseek',
        modelName: advanced.judgeModel?.modelName || 'deepseek-chat',
        api_key_enc: cryptoSvc.encrypt(deepseekKey),
      };
    }

    const neo4jPasswordEnc = cryptoSvc.encrypt(neo4jPassword);

    console.log(
      `  • ${node.id} (slug=${node.slug}, tier actual=${node.storage_tier}) -> tier='byodb', neo4j_uri='${neo4jUri}', deepseekKey=${deepseekKey ? 'ROTADA' : 'CONSERVADA'}`
    );

    if (commit) {
      const { error: updNodeErr } = await supabase
        .from('rag_nodes')
        .update({ storage_tier: 'byodb', updated_at: new Date().toISOString() })
        .eq('id', node.id);
      if (updNodeErr) throw new Error(`Error actualizando rag_nodes (${node.id}): ${updNodeErr.message}`);

      const { error: updCfgErr } = await supabase
        .from('rag_configs')
        .update({
          neo4j_uri: neo4jUri,
          neo4j_user: neo4jUser,
          neo4j_password_enc: neo4jPasswordEnc,
          neo4j_database: neo4jDatabase,
          advanced,
          updated_at: new Date().toISOString(),
        })
        .eq('rag_id', node.id);
      if (updCfgErr) throw new Error(`Error actualizando rag_configs (${node.id}): ${updCfgErr.message}`);

      if (deepseekKey) {
        await supabase
          .from('rag_evaluation_models')
          .update({ api_key_enc: cryptoSvc.encrypt(deepseekKey) })
          .eq('resource_id', node.id)
          .eq('provider', 'deepseek');
      }

      await neo4jTenantRouter.invalidateRouteCache(node.slug, node.id);
    }
  }

  try {
    await redisCache.disconnect();
  } catch (_) {}

  console.log(
    commit
      ? '✅ Migración completada: todos los nodos operan ahora bajo storage_tier="byodb" con credenciales cifradas.'
      : 'ℹ️  Dry-run finalizado sin escribir en BD. Añade --commit para aplicar los cambios.'
  );
}

main().catch((err) => {
  console.error('❌ Error en migración:', err.message);
  process.exit(1);
});
