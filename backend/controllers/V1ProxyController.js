'use strict';

/**
 * @file V1ProxyController.js
 * @description Controlador HTTP ligero (Boundary Adapter) para el Gateway
 *   OpenAI-Compatible `/v1` (CU11).
 *   Delega la protección, idempotencia, escrow y metering a `GatewayProtectionProxy`
 *   y la ejecución de negocio a `control_GatewayOpenAICompatible`.
 */

const { gatewayProtectionProxy } = require('../proxies/GatewayProtectionProxy');

const listModels = (req, res, next) => gatewayProtectionProxy.handleListModels(req, res, next);

const chatCompletions = (req, res, next) => gatewayProtectionProxy.handleChatCompletions(req, res, next);

module.exports = {
  chatCompletions,
  listModels,
};
