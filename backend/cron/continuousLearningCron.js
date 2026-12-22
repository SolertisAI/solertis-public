'use strict';

/**
 * @file continuousLearningCron.js
 * @description Orquestador nocturno del Módulo de Adquisición de Aprendizaje
 * Continuo: encola los jobs por RAG a través de JobQueueService y despacha el
 * recálculo de votos MCP deduplicado por nodo MCP único mediante
 * `McpUsageVoteRecalcObserver` (evita encolar K veces un MCP adjunto a K RAGs).
 *
 * Uso: node cron/continuousLearningCron.js | DRY_RUN=true node cron/continuousLearningCron.js
 */

const JobQueueService = require('../services/JobQueueService');
const mcpUsageVoteRecalcObserver = require('../services/mcp/McpUsageVoteRecalcObserver');
const supabase = require('../lib/supabase');
const logger = require('../lib/logger');

const RAG_JOB_TYPES = [
  'utility-judge',
  'utility-consolidate',
  'utility-autovalidate',
  'capture-funnel',
  'expansion-reward',
];

async function run(options = {}) {
  const dryRun = options.dryRun ?? (process.env.DRY_RUN === 'true');
  const windowKey = options.windowKey || new Date().toISOString().slice(0, 10);

  const [{ data: rags }, { data: mcpNodes }] = await Promise.all([
    supabase.from('rag_nodes').select('id'),
    supabase.from('mcp_nodes').select('id'),
  ]);

  const enqueued = [];
  for (const rag of rags || []) {
    for (const type of RAG_JOB_TYPES) {
      if (dryRun) {
        enqueued.push({ ragId: rag.id, type });
        continue;
      }
      try {
        const jobId = await JobQueueService.enqueue(type, { ragId: rag.id });
        enqueued.push({ ragId: rag.id, type, jobId });
      } catch (err) {
        logger.warn({ err, ragId: rag.id, type }, '[ContinuousLearningCron] No se pudo encolar job');
      }
    }
  }

  // CU15: Encolado deduplicado de mcp-vote-recalc por mcpNodeId único vía Observer
  const mcpNodeIds = (mcpNodes || []).map((n) => n.id).filter(Boolean);
  const mcpObsResult = await mcpUsageVoteRecalcObserver.onUsageWindowClosed(
    null,
    mcpNodeIds,
    windowKey,
    { dryRun }
  );

  return {
    dryRun,
    windowKey,
    enqueued: enqueued.length + mcpObsResult.enqueued.length,
    ragJobs: enqueued.length,
    mcpVoteJobs: mcpObsResult.enqueued.length,
    mcpVoteSkipped: mcpObsResult.skipped,
  };
}

if (require.main === module) {
  run()
    .then((r) => { console.log('✅ ContinuousLearningCron:', JSON.stringify(r, null, 2)); process.exit(0); })
    .catch((err) => { logger.error(err, '❌ ContinuousLearningCron falló'); process.exit(1); });
}

module.exports = { run };
