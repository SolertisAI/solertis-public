'use strict';

/**
 * @file GatewayProtectionProxy.js
 * @description Patrón Protection Proxy (CU11 — Refactor CU11.md §1–§4):
 *   Envuelve la ejecución de `IGatewayTarget` (`control_GatewayOpenAICompatible`):
 *   - Aplica rate limit por API Key vía `lib/redisCache.js` (`incrementWindow`)
 *   - Verifica y propaga `Idempotency-Key` / `X-Idempotency-Key` en `escrow_holds`
 *     vía `EscrowRepository.createHold` (200 cached en `already_processed`, 409 en `in_progress`)
 *   - Garantiza liquidación atómica (`atomic_settle_chat_escrow_with_fee`) o reembolso
 *     en `escrow_holds` según resultado del stream/JSON
 *   - Registra metering real en `api_key_usage_logs` (best-effort)
 */

const EscrowRepository = require('../repositories/EscrowRepository');
const { redisCache: defaultRedisCache } = require('../lib/redisCache');
const { openAICompatibilityAdapter } = require('../services/gateway/OpenAICompatibilityAdapter');
const { controlGatewayOpenAICompatible } = require('../controls/control_GatewayOpenAICompatible');
const logger = require('../lib/logger');

const DEFAULT_RPM = 60;

class GatewayProtectionProxy {
  /**
   * @param {object} [deps]
   * @param {object} [deps.target] - IGatewayTarget (default: controlGatewayOpenAICompatible)
   * @param {object} [deps.escrowRepository]
   * @param {object} [deps.redisCache]
   * @param {object} [deps.adapter]
   * @param {object} [deps.supabaseClient]
   */
  constructor(deps = {}) {
    this.target = deps.target || controlGatewayOpenAICompatible;
    this.escrowRepository = deps.escrowRepository || EscrowRepository;
    this.redisCache = deps.redisCache || defaultRedisCache;
    this.adapter = deps.adapter || openAICompatibilityAdapter;
    this.supabaseClient = deps.supabaseClient || null;
  }

  /**
   * Aplica rate limit por API key en Redis cuando el proxy se invoca directamente
   * sin haber pasado previamente por el contador de `openRagKeyAuth`.
   */
  async verifyRateLimit(req, res) {
    if (!req.apiKeyId || req._gatewayRateLimitChecked) return { allowed: true };

    const rpm = Number(req.apiKeyRecord?.rate_limit_rpm) > 0
      ? Number(req.apiKeyRecord.rate_limit_rpm)
      : DEFAULT_RPM;

    const rlKey = `ratelimit:gateway:${req.apiKeyId}:rpm`;
    try {
      const currentCount = await this.redisCache.incrementWindow(rlKey, 60);
      if (typeof res?.setHeader === 'function') {
        res.setHeader('X-RateLimit-Limit', String(rpm));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, rpm - currentCount)));
      }
      if (currentCount > rpm) {
        if (typeof res?.setHeader === 'function') {
          res.setHeader('Retry-After', '60');
        }
        return { allowed: false, rpm, currentCount };
      }
    } catch (err) {
      logger.warn({ err: err.message, apiKeyId: req.apiKeyId }, '[GatewayProtectionProxy] Fallback abierto en Redis rate limit');
    }
    return { allowed: true };
  }

  /**
   * Adquiere retención idempotente en `escrow_holds` propagando `Idempotency-Key`.
   */
  async acquireEscrowHold(context, idempotencyKey) {
    const estimatedMaxCostCents = Math.round((Number(context.estimatedMaxCost) || 0.05) * 100);
    return this.escrowRepository.createHold(
      context.callerUserId,
      estimatedMaxCostCents,
      context.ragId,
      `Escrow CLI: ${context.model}`,
      idempotencyKey
    );
  }

  /**
   * Finaliza el hold en escrow: reembolsa si falló con 0 caracteres emitidos,
   * o liquida atómicamente con `BadgeService.resolveFeeBreakdown` + `EscrowRepository.settleHold`.
   */
  async finalizeEscrow(holdRecord, outcome, context) {
    if (!holdRecord) return { billedCostCents: 0 };

    if (outcome.hasErrorOccurred && outcome.emittedChars === 0) {
      await this.escrowRepository.refundHold(holdRecord.id);
      return { billedCostCents: 0 };
    }

    const realCostUsd = context.pricePerCall || 0;
    const grossCostCents = Math.round(realCostUsd * 100);
    const badgeService = require('../services/BadgeService');
    const {
      consumerChargeCents: realCostCents,
      platformFeeCents,
    } = await badgeService.resolveFeeBreakdown(grossCostCents, {
      creatorId: context.ragCreatorId || null,
      consumerId: context.callerUserId || null,
    });

    await this.escrowRepository.settleHold(
      holdRecord.id,
      context.callerUserId,
      realCostCents,
      context.ragId,
      platformFeeCents,
      outcome.responsePayload
    );

    return { billedCostCents: realCostCents, platformFeeCents };
  }

  /**
   * Handler protegido para `GET /v1/models`.
   */
  handleListModels = async (req, res, next) => {
    try {
      const payload = await this.target.listAvailableModels({
        ragId: req.ragId,
        ragSlug: req.ragSlug || '',
      });
      return res.status(200).json(payload);
    } catch (err) {
      return next(err);
    }
  };

  /**
   * Handler protegido para `POST /v1/chat/completions`.
   */
  handleChatCompletions = async (req, res, next) => {
    const startedAt = Date.now();
    let holdRecord = null;
    let outcome = null;
    let billedCostCents = 0;

    try {
      const rl = await this.verifyRateLimit(req, res);
      if (!rl.allowed) {
        return res.status(429).json({
          error: {
            message: `Rate limit excedido (${rl.rpm} req/min para esta API Key).`,
            type: 'rate_limit_error',
          },
        });
      }

      const context = {
        apiKeyId: req.apiKeyId || null,
        callerUserId: req.callerUserId,
        ragId: req.ragId,
        ragSlug: req.ragSlug,
        ragCreatorId: req.ragCreatorId || null,
        ragPricingModel: req.ragPricingModel || 'free',
        pricePerCall: req.pricePerCall || 0,
        estimatedMaxCost: req.estimatedMaxCost,
        providerCredentials: req.providerCredentials,
        model: req.body?.model || '',
      };

      if (context.ragPricingModel === 'paid') {
        const idempotencyKey = req.headers?.['idempotency-key'] || req.headers?.['x-idempotency-key'] || null;
        const holdResult = await this.acquireEscrowHold(context, idempotencyKey);
        const { already_processed, in_progress, hold, cached_response } = holdResult || {};

        if (already_processed) {
          const cached = cached_response ?? hold?.response_payload ?? { ok: true, idempotent: true };
          return res.status(200).json(cached);
        }

        if (in_progress) {
          return res.status(409).json({
            error: {
              message: 'Inferencia idempotente en curso. Reintente en breve.',
              type: 'conflict_error',
              hold_id: hold?.id || null,
            },
          });
        }

        holdRecord = hold || holdResult;
      }

      outcome = await this.target.executeChatCompletion(req, res, context);

      if (holdRecord) {
        const settlement = await this.finalizeEscrow(holdRecord, outcome, context);
        billedCostCents = settlement.billedCostCents;
      }

      await this.adapter.logUsageToDb(this.supabaseClient, {
        api_key_id: req.apiKeyId,
        user_id: req.callerUserId || null,
        rag_id: req.ragId || null,
        escrow_hold_id: holdRecord?.id || null,
        endpoint: '/v1/chat/completions',
        model: outcome?.model || req.body?.model || null,
        status_code: outcome?.hasErrorOccurred ? 500 : 200,
        aborted: Boolean(outcome?.clientAborted),
        latency_ms: Date.now() - startedAt,
        prompt_tokens: outcome?.promptTokens || 0,
        completion_tokens: outcome?.completionTokens || 0,
        total_tokens: outcome?.totalTokens || 0,
        cost_cents: billedCostCents,
      });
    } catch (err) {
      if (holdRecord) {
        try {
          await this.escrowRepository.refundHold(holdRecord.id);
        } catch (_) { /* best-effort refund */ }
      }

      await this.adapter.logUsageToDb(this.supabaseClient, {
        api_key_id: req.apiKeyId,
        user_id: req.callerUserId || null,
        rag_id: req.ragId || null,
        escrow_hold_id: holdRecord?.id || null,
        endpoint: '/v1/chat/completions',
        model: req.body?.model || null,
        status_code: err?.statusCode || 500,
        aborted: Boolean(outcome?.clientAborted),
        latency_ms: Date.now() - startedAt,
        prompt_tokens: outcome?.promptTokens || 0,
        completion_tokens: outcome?.completionTokens || 0,
        total_tokens: outcome?.totalTokens || 0,
        cost_cents: billedCostCents,
      });

      return next(err);
    }
  };
}

const gatewayProtectionProxy = new GatewayProtectionProxy();

module.exports = {
  GatewayProtectionProxy,
  gatewayProtectionProxy,
};
