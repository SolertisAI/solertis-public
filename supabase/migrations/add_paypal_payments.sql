-- ============================================================================
-- PayPal Payments — idempotencia y trazabilidad de pagos reales.
--
-- Registra cada orden de PayPal y su estado de captura para evitar doble
-- acreditación cuando el webhook (PAYMENT.CAPTURE.COMPLETED) y el flujo de
-- captura síncrono (capture-order) llegan casi al mismo tiempo.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.paypal_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    paypal_order_id TEXT UNIQUE NOT NULL,
    capture_id TEXT,
    user_id UUID REFERENCES public.users(id),
    amount NUMERIC NOT NULL,
    badge_type TEXT,
    status TEXT NOT NULL DEFAULT 'CREATED',  -- CREATED | CAPTURED | FAILED
    created_at TIMESTAMP DEFAULT now(),
    captured_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_paypal_payments_user_id ON public.paypal_payments(user_id);
CREATE INDEX IF NOT EXISTS idx_paypal_payments_capture_id ON public.paypal_payments(capture_id);
