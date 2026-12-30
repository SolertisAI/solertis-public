-- Migración M2 (REFACTORING_PLAN.md)
-- Crea la RPC atomic_refund_escrow_hold para reembolsar un escrow de forma atómica
-- (D9: transacción que antes hacía 3 round trips independientes).
--
-- La función:
--   1. Verifica que el hold exista y esté en estado 'held'
--   2. Actualiza credits del usuario atómicamente
--   3. Marca el hold como 'expired_refunded'
--   4. Inserta registro en transactions
-- Todo en una sola transacción PostgreSQL.

CREATE OR REPLACE FUNCTION atomic_refund_escrow_hold(p_hold_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_hold    escrow_holds%ROWTYPE;
    v_amount  NUMERIC;
BEGIN
    -- 1. Bloquear y verificar el hold
    SELECT * INTO v_hold
    FROM escrow_holds
    WHERE id = p_hold_id AND status = 'held'
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'message', 'Hold no encontrado o ya no está en estado held'
        );
    END IF;

    v_amount := v_hold.amount;

    -- 2. Reembolsar créditos al usuario atómicamente
    UPDATE users
    SET credits = credits + v_amount
    WHERE id = v_hold.user_id;

    -- 3. Marcar hold como expirado/reembolsado
    UPDATE escrow_holds
    SET
        status       = 'expired_refunded',
        settled_at   = NOW(),
        description  = COALESCE(description, 'Escrow') || ' — expirado y reembolsado automáticamente'
    WHERE id = p_hold_id;

    -- 4. Registrar transacción de reembolso
    INSERT INTO transactions (user_id, type, amount, description)
    VALUES (
        v_hold.user_id,
        'refund',
        v_amount,
        'Reembolso automático de escrow expirado (ID: ' || p_hold_id::TEXT || ')'
    );

    RETURN jsonb_build_object(
        'success', true,
        'refunded', v_amount,
        'user_id', v_hold.user_id
    );
END;
$$;

GRANT EXECUTE ON FUNCTION atomic_refund_escrow_hold(UUID) TO service_role;
