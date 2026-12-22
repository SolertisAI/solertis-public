-- Auditoría Fase 1.4: Depósito atómico
-- Reemplaza el read-modify-write race condition en WalletService.deposit()
-- por una RPC atómica que actualiza credits e inserta la transacción en un solo paso.

CREATE OR REPLACE FUNCTION public.atomic_deposit(
    p_user_id UUID,
    p_amount INTEGER,
    p_description TEXT DEFAULT NULL
)
RETURNS SETOF public.transactions
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_tx public.transactions;
BEGIN
    -- Lock the user row FOR UPDATE to prevent concurrent deposits
    PERFORM id FROM public.users WHERE id = p_user_id FOR UPDATE;

    -- Atomic increment
    UPDATE public.users
    SET credits = COALESCE(credits, 0) + p_amount
    WHERE id = p_user_id;

    -- Record the transaction
    INSERT INTO public.transactions (user_id, type, amount, description)
    VALUES (p_user_id, 'deposit', p_amount, COALESCE(p_description, 'Depósito de ' || p_amount || ' créditos'))
    RETURNING * INTO v_tx;

    RETURN NEXT v_tx;
END;
$$;
