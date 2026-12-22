/**
 * @file EscrowReconciliationService.js
 * @description Worker de conciliación de escrows expirados (zombie escrows).
 *
 * Cuando una inferencia falla catastróficamente (timeout de red, crash del
 * servidor, error MCP externo), el código de liquidación nunca se ejecuta.
 * Este servicio corre en background (vía setInterval) y libera automáticamente
 * los escrows cuyo TTL haya expirado, devolviendo los créditos al usuario.
 *
 * Referencia: docs/REPORT-Ideal-Flows.md §2 (Flujo Ideal: Escrow con Conciliación)
 */

'use strict';

const supabase = require('../lib/supabase');
const logger = require('../lib/logger');

const RECONCILIATION_INTERVAL_MS = 300000; // cada 5 minutos (Fase 0: era 60 s)
const ESROW_TTL_MS = 300000; // 5 minutos — mismo valor que LOCK_TTL en JobQueueService

// D9: Límite de escrows a procesar por ciclo para evitar escaneo ilimitado
const BATCH_LIMIT = 100;

let interval = null;

/**
 * Inicia el worker de conciliación.
 */
const start = () => {
    if (interval) return;
    logger.info({ intervalMs: RECONCILIATION_INTERVAL_MS }, '[EscrowReconciliation] Worker iniciado');
    interval = setInterval(reconcileExpiredHolds, RECONCILIATION_INTERVAL_MS);
    if (interval.unref) interval.unref();
};

/**
 * Detiene el worker gracefulmente.
 */
const stop = () => {
    if (interval) {
        clearInterval(interval);
        interval = null;
        logger.info('[EscrowReconciliation] Worker detenido');
    }
};

/**
 * Busca escrows expirados (HELD + expires_at < NOW()) y los reembolsa.
 * D9: usa batch BATCH_LIMIT para evitar escaneo ilimitado de la tabla.
 * @returns {Promise<number>} Cantidad de escrows reembolsados
 */
const reconcileExpiredHolds = async () => {
    try {
        const now = new Date().toISOString();

        // 1. Obtener escrows expirados (con límite para no escanear sin fin)
        const { data: expiredHolds, error } = await supabase
            .from('escrow_holds')
            .select('id, user_id, amount, description')
            .eq('status', 'held')
            .lt('expires_at', now)
            .limit(BATCH_LIMIT); // D9: límite de lote

        if (error) {
            logger.error({ err: error.message }, '[EscrowReconciliation] Error fetching expired holds');
            return 0;
        }

        if (!expiredHolds || expiredHolds.length === 0) return 0;

        logger.info({ count: expiredHolds.length }, "[EscrowReconciliation] Reembolsando escrows expirados");

        const results = await Promise.allSettled(
          expiredHolds.map(hold => refundHold(hold))
        );

        const succeeded = results.filter(r => r.status === 'fulfilled').length;
        const failed = results.filter(r => r.status === 'rejected').length;
        if (failed > 0) {
          logger.warn({ succeeded, total: expiredHolds.length, failed }, "[EscrowReconciliation] Reembolso parcial");
        }

        return succeeded;
    } catch (err) {
        logger.error({ err: err.message }, '[EscrowReconciliation] Error');
        return 0;
    }
};

/**
 * Reembolsa un escrow expirado individual.
 * D9: usa la RPC atomic_refund_escrow_hold para garantizar atomicidad.
 * Si la RPC no existe (migración M2 pendiente), hace fallback a las 3 queries originales.
 * @param {object} hold  Escrow hold de la BD (mínimo: { id, user_id, amount, description })
 */
const refundHold = async (hold) => {
    try {
        // Intentar usar la RPC atómica (M2)
        const { data: rpcResult, error: rpcError } = await supabase
            .rpc('atomic_refund_escrow_hold', { p_hold_id: hold.id });

        if (!rpcError) {
            if (rpcResult?.success === false) {
                logger.warn({ holdId: hold.id, message: rpcResult.message }, "[EscrowReconciliation] RPC rechazó hold");
            } else {
                logger.info({ refunded: rpcResult?.refunded, userId: hold.user_id, holdId: hold.id }, "[EscrowReconciliation] Reembolsado");
            }
            return;
        }

        // Fallback si la RPC no existe aún (migración M2 pendiente)
        if (rpcError.message && rpcError.message.includes('function "atomic_refund_escrow_hold"')) {
            logger.warn('[EscrowReconciliation] RPC atómica no disponible, usando fallback (aplicar M2_atomic_refund_escrow.sql)');
            await refundHoldFallback(hold);
            return;
        }

        throw rpcError;
    } catch (err) {
        logger.error({ holdId: hold.id, err: err.message }, "[EscrowReconciliation] Error reembolsando hold");
    }
};

/**
 * Fallback sin RPC: hace las 3 queries originales (no atómico).
 * Solo se usa si la migración M2 no ha sido aplicada.
 * @param {object} hold
 */
const refundHoldFallback = async (hold) => {
    const { data: userData } = await supabase
        .from('users')
        .select('credits')
        .eq('id', hold.user_id)
        .single();

    const currentCredits = Number(userData?.credits) || 0;
    const refundAmount = Number(hold.amount) || 0;

    await supabase
        .from('users')
        .update({ credits: currentCredits + refundAmount })
        .eq('id', hold.user_id);

    await supabase
        .from('escrow_holds')
        .update({
            status: 'expired_refunded',
            settled_at: new Date().toISOString(),
            description: `${hold.description || 'Escrow'} — expirado y reembolsado automáticamente`
        })
        .eq('id', hold.id);

    logger.info({ refundAmount, userId: hold.user_id, holdId: hold.id }, "[EscrowReconciliation] Reembolsado (fallback)");
};

module.exports = {
    start,
    stop,
    reconcileExpiredHolds,
    refundHold
};

