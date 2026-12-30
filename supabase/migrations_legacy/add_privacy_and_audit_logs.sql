-- Migration: add_privacy_and_audit_logs
-- Adds columns for privacy consent to public.users and creates public.audit_logs table.

-- 1. Add privacy columns to users table
ALTER TABLE public.users 
ADD COLUMN IF NOT EXISTS privacy_consent BOOLEAN DEFAULT false,
ADD COLUMN IF NOT EXISTS privacy_consent_date TIMESTAMP WITH TIME ZONE DEFAULT NULL;

-- 2. Create audit_logs table
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    resource_id TEXT,
    ip_address TEXT,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 3. Set proper grants (similar to other tables)
GRANT ALL PRIVILEGES ON TABLE public.audit_logs TO postgres, service_role, anon, authenticated;
