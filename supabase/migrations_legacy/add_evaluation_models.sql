-- Migration: Add evaluation models and per-model RAGAS results
-- Purpose: Decouple inference model from evaluation models, allow per-model metrics tracking

-- Table: rag_evaluation_models — stores which LLMs to use for RAGAS evaluation
CREATE TABLE IF NOT EXISTS public.rag_evaluation_models (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('deepseek', 'chatgpt', 'claude', 'gemini')),
    model_name TEXT NOT NULL,
    api_key_enc TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rag_eval_models_rag_id ON public.rag_evaluation_models(rag_id);

-- Table: rag_evaluation_results — stores per-model RAGAS metric results
CREATE TABLE IF NOT EXISTS public.rag_evaluation_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    evaluation_model_id UUID NOT NULL REFERENCES public.rag_evaluation_models(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model_name TEXT NOT NULL,
    faithfulness NUMERIC(5,3),
    answer_relevance NUMERIC(5,3),
    context_precision NUMERIC(5,3),
    context_recall NUMERIC(5,3),
    delta_q NUMERIC(6,3),
    total_test_cases INTEGER DEFAULT 0,
    previous_faithfulness NUMERIC(5,3),
    previous_answer_relevance NUMERIC(5,3),
    previous_context_precision NUMERIC(5,3),
    previous_context_recall NUMERIC(5,3),
    details JSONB,
    evaluated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rag_eval_results_rag_id ON public.rag_evaluation_results(rag_id);
CREATE INDEX IF NOT EXISTS idx_rag_eval_results_model_id ON public.rag_evaluation_results(evaluation_model_id);
CREATE INDEX IF NOT EXISTS idx_rag_eval_results_rag_model ON public.rag_evaluation_results(rag_id, evaluation_model_id);
