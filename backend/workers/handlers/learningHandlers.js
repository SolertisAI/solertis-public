'use strict';

/**
 * @file learningHandlers.js
 * @description Handlers de aprendizaje continuo, votos MCP y rotación de claves
 * extraídos de `JobQueueService.js` (D21).
 */

function registerLearningHandlers(registerHandler) {
    // Juez de utilidad muestreado (capa 2).
    registerHandler('utility-judge', async (payload) => {
        const { ragId } = payload;
        const UtilityJudgeService = require('../../services/UtilityJudgeService');
        return await UtilityJudgeService.runScheduled(ragId);
    });

    // Consolidación/poda del libro mayor (tabla de decisión benchmark×UX).
    registerHandler('utility-consolidate', async (payload) => {
        const { ragId } = payload;
        const UtilityLedgerService = require('../../services/UtilityLedgerService');
        const accumulated = await UtilityLedgerService.accumulateFromObservations(ragId);
        // C1/A7: refrescar quórum de usuarios y estado de benchmark antes de decidir.
        const benchmark = await UtilityLedgerService.syncBenchmarkState(ragId);
        const recount = await UtilityLedgerService.recountQuorum(ragId);
        const decisions = await UtilityLedgerService.consolidateAndPrune(ragId);
        return { accumulated, benchmark, recount, decisions };
    });

    // Auto-validación E2 (P4.1): untested → flagged/confirmed vía juez multi-provider.
    registerHandler('utility-autovalidate', async (payload) => {
        const { ragId } = payload;
        const UtilityLedgerService = require('../../services/UtilityLedgerService');
        return await UtilityLedgerService.autoValidateUntested(ragId);
    });

    // Recalculo de votos MCP desde mcp_usage_log (S9–S11).
    registerHandler('mcp-vote-recalc', async (payload) => {
        const { ragId, mcpNodeId } = payload || {};
        if (mcpNodeId) {
            const controlVotarNodoMCP = require('../../controls/control_VotarNodoMCP');
            return await controlVotarNodoMCP.recalcularVotosNodo(mcpNodeId);
        }
        const McpVoteService = require('../../services/McpVoteService');
        return await McpVoteService.recalculate(ragId);
    });

    // Embudo de captura E1 (solo actúa si autoCaptureEnabled === true).
    registerHandler('capture-funnel', async (payload) => {
        const { ragId } = payload;
        const CaptureFunnelService = require('../../services/CaptureFunnelService');
        return await CaptureFunnelService.run(ragId);
    });

    // Recompensas E3 (idempotente vía atomic_expansion_reward).
    registerHandler('expansion-reward', async (payload) => {
        const { ragId } = payload;
        const ExpansionRewardsService = require('../../services/ExpansionRewardsService');
        return await ExpansionRewardsService.payConfirmed(ragId);
    });

    // Rotación de claves de cifrado por lotes sobre Supabase Vault KMS (DT2).
    registerHandler('rotate-encryption-keys', async (payload = {}) => {
        const { keyVaultService } = require('../../services/security/KeyVaultService');
        const { keyRotationWorker } = require('../../services/security/KeyRotationWorker');
        await keyVaultService.initialize({ bootstrapFromEnv: false });
        return await keyRotationWorker.rotateAll({
            targetVersion: payload.targetVersion,
            commit: payload.commit !== false,
            actorUserId: payload.actorUserId || null,
        });
    });
}

module.exports = { registerLearningHandlers };
