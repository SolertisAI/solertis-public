'use strict';

/**
 * @file index.js
 * @description Registro modular de handlers de `JobQueueService` (D21).
 */

const { handleMcpPayout } = require('./mcpPayoutHandler');
const { registerLearningHandlers } = require('./learningHandlers');

function registerExtractedHandlers(registerHandler) {
    registerHandler('mcp-payout', handleMcpPayout);
    registerLearningHandlers(registerHandler);
}

module.exports = {
    registerExtractedHandlers,
    handleMcpPayout,
    registerLearningHandlers,
};
