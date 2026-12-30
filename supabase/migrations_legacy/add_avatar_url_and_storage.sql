-- ============================================================
-- Migración: Agregar columna avatar_url + bucket avatars
-- Fecha: 2026-07-08
-- Descripción: Soporte para fotos de perfil subidas por el usuario.
--   avatar_url almacena la URL pública de Supabase Storage.
--   Cuando es NULL, se usa DiceBear (avatar_style + avatar_seed).
-- ============================================================

-- 1. Columna avatar_url en users
ALTER TABLE public.users
ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT NULL;

-- 2. Crear bucket 'avatars' para almacenamiento de fotos de perfil
--    (Supabase Storage se configura via SQL o Dashboard; aquí usamos la API de storage)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  true,                        -- bucket público (lectura sin auth)
  2097152,                     -- 2MB max
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- 3. Eliminar políticas existentes si las hay (para recrearlas limpiamente)
DROP POLICY IF EXISTS "avatars_insert_own" ON storage.objects;
DROP POLICY IF EXISTS "avatars_select_public" ON storage.objects;
DROP POLICY IF EXISTS "avatars_delete_own" ON storage.objects;

-- 4. Política RLS: usuarios autenticados pueden subir su propio avatar
CREATE POLICY "avatars_insert_own"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- 5. Política RLS: cualquiera puede leer avatares (bucket público)
CREATE POLICY "avatars_select_public"
ON storage.objects
FOR SELECT
TO public
USING (bucket_id = 'avatars');

-- 6. Política RLS: usuarios autenticados pueden eliminar su propio avatar
CREATE POLICY "avatars_delete_own"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = auth.uid()::text
);
