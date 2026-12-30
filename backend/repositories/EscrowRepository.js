'use strict';

const BaseRepository = require('./BaseRepository');

function isMissingRpcError(error) {
  const code = String(error?.code || '');
  return code === '42883' || code === 'PGRST202';
}

class EscrowRepository extends BaseRepository {
  constructor() {
    super('escrow_holds');
  }

  /**
   * Crea un hold de escrow con toda la atomicidad en la RPC
   * `atomic_create_escrow_hold` (Omisión #6): deducción de créditos + INSERT
   * + protección de idempotencia (ON CONFLICT DO NOTHING) en una sola
   * transacción PostgreSQL. Reemplaza la antigua secuencia
   * `atomic_deduct_credits` + INSERT manual.
   *
   * @param {string} userId
   * @param {number} amount  Monto en CENTAVOS (entero). La RPC
   *   `atomic_create_escrow_hold` debita créditos y persiste el hold todo
   *   en centavos (amount == amount_cents).
   * @param {string} ragId
   * @param {string} description
   * @param {string|null} idempotencyKey  Clave X-Idempotency-Key (opcional)
   * @returns {Promise<object>} { success, already_processed?, in_progress?, hold: {...} }
   */
  async createHold(userId, amount, ragId, description, idempotencyKey = null) {
    const { data, error } = await this.supabase.rpc('atomic_create_escrow_hold', {
      p_user_id:         userId,
      p_amount:          amount,
      p_rag_id:          ragId,
      p_description:     description,
      p_idempotency_key: idempotencyKey,
    });
    if (error) {
      const err = new Error(error.message && error.message.includes('CRÉDITOS_INSUFICIENTES')
        ? 'Créditos insuficientes para realizar la consulta en este RAG pago.'
        : `atomic_create_escrow_hold falló: ${error.message}`);
      err.statusCode = error.message && error.message.includes('CRÉDITOS_INSUFICIENTES') ? 402 : 500;
      throw err;
    }

    // La RPC retorna { success: false, error: 'CRÉDITOS_INSUFICIENTES' } como DATA
    // (no como error de PostgREST). Validar explícitamente para no continuar con
    // un hold inexistente (cobro fantasma / 500 en runtime).
    if (!data || data.success === false) {
      const err = new Error(data?.error === 'CRÉDITOS_INSUFICIENTES'
        ? 'Créditos insuficientes para realizar la consulta en este RAG pago.'
        : (data?.error || 'atomic_create_escrow_hold falló: respuesta inválida'));
      err.statusCode = data?.error === 'CRÉDITOS_INSUFICIENTES' ? 402 : 500;
      throw err;
    }

    return data; // { success, already_processed?, in_progress?, hold: {...} }
  }

  async settleHold(holdId, userId, realCostCents, ragId, platformFeeCents = 0, responsePayload = null) {
    // Usar la RPC atómica de liquidación
    const { data, error } = await this.supabase.rpc('atomic_settle_chat_escrow_with_fee', {
      p_escrow_id: holdId,
      p_real_cost_cents: realCostCents,
      p_rag_id: ragId,
      p_platform_fee_cents: platformFeeCents,
      p_response_payload: responsePayload,
    });

    // RPC respondió y fue exitosa → retornar directamente
    if (!error && data && data.success !== false) return data;

    // RPC respondió pero rechazó (ej. hold ya settled): propagar 409 sin tocar fallback.
    if (!error && data && data.success === false) {
      const err = new Error(data.error || 'atomic_settle_chat_escrow_with_fee rechazó la liquidación');
      err.statusCode = 409;
      throw err;
    }

    // Fail-closed: el fallback JS no atómico SOLO se permite en NODE_ENV === 'test'
    // cuando la RPC no existe (42883 / PGRST202). Cualquier otro error se propaga inmediatamente.
    if (!(process.env.NODE_ENV === 'test' && isMissingRpcError(error))) {
      this._throwIfError(error || new Error('atomic_settle_chat_escrow_with_fee falló: respuesta inválida'), `settleHold(${holdId})`);
    }

    // ── Fallback manual (EXCLUSIVO test + RPC ausente 42883/PGRST202) ──
    // Fix C1: fallback atómico-condicional.
    // 1) Leer el hold ANTES de liquidar para conocer el monto retenido y poder
    //    reembolsar el sobrante (estimated - real) al consumidor. La RPC
    //    atomic_settle_chat_escrow_with_fee hace este refund + acreditación de
    //    earnings internamente; el fallback debe replicar ese comportamiento de
    //    forma best-effort (ver abajo).
    const { data: hold } = await this.supabase
      .from(this.table)
      .select('id, amount_cents, user_id')
      .eq('id', holdId)
      .single();

    // Calcular el sobrante ANTES del UPDATE condicional: el monto estimado a
    // reembolsar es el retenido originalmente (estimated - real), no el
    // amount_cents ya sobreescrito por la liquidación.
    const estimatedCents = Number(hold?.amount_cents) || 0;
    const refundCents = estimatedCents - realCostCents;

    // 2) UPDATE condicional: SOLO aplica si el hold sigue `held` y pertenece al
    //    usuario. Si otra operación (retry, reconciliación) ya lo liquidó, no
    //    pisamos su estado.
    const { data: updated, error: updateError } = await this.supabase
      .from(this.table)
      .update({
        status: 'settled',
        amount_cents: realCostCents,
        settled_at: new Date().toISOString(),
        response_payload: responsePayload,
      })
      .eq('id', holdId)
      .eq('user_id', userId)
      .eq('status', 'held')
      .select('id, amount_cents')
      .single();

    if (updateError) {
      this._throwIfError(updateError, `settleHold(${holdId})`);
    }

    if (!updated) {
      // El hold ya no está `held` (otra operación ganó la carrera): NO pisar
      // estado ajeno. Se lanza 409 para que el controller no responda 200 con
      // liquidación fantasma ni intente revertir un settle ya ejecutado.
      const err = new Error('settleHold: hold ya liquidado o en otro estado');
      err.statusCode = 409;
      throw err;
    }

    // 3) Reembolsar el sobrante (estimated - real) al consumidor, de forma
    //    BEST-EFFORT pero NO silenciosa: si el refund falla, se loguea y se deja
    //    el hold settled (no reintentos en bucle). La reconciliación de
    //    sobrantes huérfanos es responsabilidad de un futuro job de
    //    reconciliación (fuera de alcance de este fix).
    if (refundCents > 0) {
      try {
        await this.supabase.rpc('atomic_refund_credits', {
          p_user_id: userId,
          p_amount: refundCents,
        });
      } catch (refundErr) {
        console.error(
          `[EscrowRepository] settleHold(${holdId}): no se pudo reembolsar sobrante ` +
          `${refundCents}c al usuario ${userId} tras el fallback (hold quedó settled). ` +
          `Reconciliación pendiente de job futuro. Detalle: ${refundErr?.message || refundErr}`
        );
      }
    }

    // NOTA: la acreditación de earnings al creador y el registro de
    // transacciones los hace la RPC atómica en el camino feliz; en el fallback
    // quedan pendientes de un job de reconciliación (fuera de alcance).
    return { success: true, holdId, realCostCents, fallback: true, refund_cents: refundCents };
  }

  async refundHold(holdId) {
    // Intentar RPC atómica
    const { data, error: rpcError } = await this.supabase.rpc('atomic_refund_escrow_hold', {
      p_hold_id: holdId,
    });

    if (!rpcError) return data;

    // Fail-closed: el fallback manual SOLO se permite en NODE_ENV === 'test'
    // cuando la función RPC no existe (42883 / PGRST202).
    if (process.env.NODE_ENV === 'test' && isMissingRpcError(rpcError)) {
      // RPC no existe — fallback manual
      const { data: hold } = await this.supabase
        .from(this.table)
        .select('id, user_id, amount, status')
        .eq('id', holdId)
        .eq('status', 'held')
        .single();

      if (!hold) {
        return { success: false, message: 'Hold no encontrado o ya procesado' };
      }

      // Reembolsar créditos. hold.amount está en CENTAVOS (unidad única del
      // flujo de escrow) → atomic_refund_credits suma centavos de forma
      // coherente con el débito inicial.
      try {
        await this.supabase.rpc('atomic_refund_credits', {
          p_user_id: hold.user_id,
          p_amount: hold.amount,
        });
      } catch (_) {
        // Fallback manual de créditos
        const { data: userData } = await this.supabase
          .from('users')
          .select('credits')
          .eq('id', hold.user_id)
          .single();
        const currentCredits = Number(userData?.credits) || 0;
        await this.supabase
          .from('users')
          .update({ credits: currentCredits + Number(hold.amount) })
          .eq('id', hold.user_id);
      }

      await this.supabase
        .from(this.table)
        .update({
          status: 'expired_refunded',
          settled_at: new Date().toISOString(),
        })
        .eq('id', holdId);

      return { success: true, refunded: hold.amount, holdId };
    }

    this._throwIfError(rpcError, `refundHold(${holdId})`);
  }
}

module.exports = new EscrowRepository();
