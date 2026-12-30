'use strict';

/**
 * @file mcpPayoutHandler.js
 * @description Handler idempotente para `mcp-payout` extraído de `JobQueueService.js` (D21).
 */

const supabase = require('../../lib/supabase');
const logger = require('../../lib/logger');

async function handleMcpPayout(payload, jobId) {
    const { creatorId, amountCents, usageLogId, description } = payload || {};

    // 1. Validación del payload
    if (!creatorId) {
        throw new Error('mcp-payout: payload inválido — falta creatorId');
    }
    if (typeof amountCents !== 'number' || !Number.isFinite(amountCents) || amountCents <= 0) {
        throw new Error(`mcp-payout: payload inválido — amountCents debe ser número > 0 (recibido: ${JSON.stringify(amountCents)})`);
    }
    if (!usageLogId) {
        throw new Error('mcp-payout: payload inválido — falta usageLogId');
    }

    const referenceId = String(usageLogId);
    const txDescription = description || 'Ingreso por uso de MCP Tool';
    const paidAt = new Date().toISOString();

    // 2. Idempotencia: ¿ya se pagó este usage_log?
    const { data: existingTx, error: txQueryError } = await supabase
        .from('transactions')
        .select('id')
        .eq('reference_id', referenceId)
        .in('type', ['mcp_credit', 'mcp_payout'])
        .maybeSingle();

    if (txQueryError) throw txQueryError;

    if (existingTx) {
        logger.warn({ jobId, usageLogId, referenceId }, '[JobQueue] mcp-payout: pago ya registrado, se omite (idempotente)');
        return { skipped: true, reason: 'already_paid', referenceId };
    }

    logger.info({ jobId, creatorId, amountCents, usageLogId }, '[JobQueue] mcp-payout: acreditando earnings al creador');

    // 3. Acreditar créditos al creador + registrar la transacción atómicamente vía RPC.
    const { error: rpcError } = await supabase.rpc('atomic_mcp_payout', {
        p_creator_id: creatorId,
        p_amount: amountCents,
        p_description: txDescription,
        p_usage_log_id: usageLogId,
    });

    if (rpcError) {
        if (rpcError.code === '23505' || (rpcError.message && rpcError.message.includes('duplicate key'))) {
            logger.warn({ jobId, usageLogId, referenceId }, '[JobQueue] mcp-payout: RPC reportó duplicado, se omite');
            return { skipped: true, reason: 'already_paid', referenceId };
        }
        throw rpcError;
    }

    const creditedViaRpc = true;

    // 4. Actualizar marcador opcional si la columna `creator_paid_at` existe en el esquema.
    const { error: logUpdateError } = await supabase
        .from('mcp_usage_log')
        .update({ creator_paid_at: paidAt })
        .eq('id', usageLogId);

    if (logUpdateError && !(logUpdateError.message && logUpdateError.message.includes('column "creator_paid_at" does not exist'))) {
        throw logUpdateError;
    }

    return {
        credited: true,
        creatorId,
        amountCents,
        usageLogId,
        referenceId,
        viaRpc: creditedViaRpc,
        paidAt,
    };
}

module.exports = { handleMcpPayout };
