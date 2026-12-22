-- Description: Agrega las columnas status y error a la tabla data_sources para tracking de ingesta asíncrona.
ALTER TABLE public.data_sources
ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'ingesting', 'completed', 'failed')),
ADD COLUMN IF NOT EXISTS error TEXT;
