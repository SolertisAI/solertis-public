'use strict';

/**
 * @file McpUsageVoteRecalcObserver.js
 * @description Observador GoF (Observer) que reacciona al cierre de ventana de uso MCP
 *   y encola trabajos idempotentes `mcp-vote-recalc` por nodo MCP único, eliminando
 *   encolamientos duplicados cuando un mismo MCP está adjunto a K nodos RAG (CU15).
 */

const JobQueueService = require('../JobQueueService');
const logger = require('../../lib/logger');

class IMcpUsageObserver {
    /**
     * @param {string|null} _ragId
     * @param {string[]} _mcpNodeIds
     * @param {string} [_windowKey]
     * @returns {Promise<object>}
     */
    async onUsageWindowClosed(_ragId, _mcpNodeIds, _windowKey) {
        throw new Error('IMcpUsageObserver.onUsageWindowClosed() debe implementarse en la subclase.');
    }
}

class McpUsageVoteRecalcObserver extends IMcpUsageObserver {
    /**
     * @param {object} [deps]
     * @param {object} [deps.jobQueueService]
     * @param {object} [deps.logger]
     */
    constructor(deps = {}) {
        super();
        this.jobQueueService = deps.jobQueueService || JobQueueService;
        this.logger = deps.logger || logger;
    }

    /**
     * Encola un trabajo `mcp-vote-recalc` deduplicado por `(mcpNodeId, windowKey)`.
     *
     * @param {string|null} ragId - RAG origen (opcional, trazabilidad)
     * @param {string[]} mcpNodeIds - IDs de nodos MCP con actividad en la ventana
     * @param {string} [windowKey] - Clave de ventana diaria YYYY-MM-DD
     * @param {object} [options] - { dryRun?: boolean }
     * @returns {Promise<{enqueued: Array<{mcpNodeId:string, idempotencyKey:string, jobId?:string}>, skipped: number, windowKey: string}>}
     */
    async onUsageWindowClosed(ragId, mcpNodeIds, windowKey = new Date().toISOString().slice(0, 10), options = {}) {
        const dryRun = Boolean(options.dryRun);
        const uniqueIds = [...new Set((mcpNodeIds || []).filter(Boolean))];
        const enqueued = [];
        let skipped = 0;

        for (const mcpNodeId of uniqueIds) {
            const idempotencyKey = `mcp-vote:${mcpNodeId}:${windowKey}`;
            if (dryRun) {
                enqueued.push({ mcpNodeId, idempotencyKey });
                continue;
            }

            try {
                const payload = {
                    mcpNodeId,
                    windowKey,
                    idempotencyKey,
                    ...(ragId ? { ragId } : {}),
                };
                const jobId = await this.jobQueueService.enqueue('mcp-vote-recalc', payload, idempotencyKey);
                if (jobId === null) {
                    skipped++;
                } else {
                    enqueued.push({ mcpNodeId, idempotencyKey, jobId });
                }
            } catch (err) {
                skipped++;
                this.logger.warn(
                    { err, ragId, mcpNodeId, windowKey, idempotencyKey },
                    '[McpUsageVoteRecalcObserver] No se pudo encolar mcp-vote-recalc'
                );
            }
        }

        return { enqueued, skipped, windowKey };
    }
}

const defaultObserver = new McpUsageVoteRecalcObserver();

module.exports = defaultObserver;
module.exports.IMcpUsageObserver = IMcpUsageObserver;
module.exports.McpUsageVoteRecalcObserver = McpUsageVoteRecalcObserver;
