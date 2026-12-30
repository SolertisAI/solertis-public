'use strict';

/**
 * @file queryHelpers.js
 * @description Constantes de selects de Supabase reutilizables para evitar
 * over-fetching de columnas sensibles o innecesarias (D2/D5 del REFACTORING_PLAN.md).
 *
 * Uso típico:
 *   const { USER_PROFILE_FIELDS } = require('../lib/queryHelpers');
 *   supabase.from('users').select(USER_PROFILE_FIELDS)...
 */

// Campos públicos de perfil de usuario (excluye campos sensibles: email, credits, etc.)
const USER_PROFILE_FIELDS = 'id, username, headline, avatar_style, avatar_seed, avatar_url, preferred_role';

// Resumen de un nodo RAG para listados e inferencia (excluye credenciales y campos pesados)
const RAG_NODE_SUMMARY = 'id, slug, title, short_description, category, stars, forks, created_at, status, visibility, db_engine, storage_tier, license, pricing_model, price_per_call, size_bytes, node_count, top_k, creator_id, tags';

// Proyección explícita del detalle de un rag_nodes (sin `SELECT *`) para `getRagById`.
// Reemplaza el `*,` heredado que exponía columnas internas/voluminosas no declaradas.
const RAG_NODE_DETAIL_FIELDS = 'id, slug, title, short_description, long_description, structured_description, category, status, visibility, tags, stars, forks, db_engine, storage_tier, license, pricing_model, price_per_call, size_bytes, node_count, dimensions, top_k, is_competition, competition_prize, reward_pool_cents, created_at, updated_at, creator_id, parent_rag_id, accuracy, recall, entities, limitations, prompts, embedding_model, inference_model';

// Proyección pública de `data_sources` para no-owners e invitados (excluye `error` y `sql_source_config`).
const DATA_SOURCE_PUBLIC_FIELDS = 'id, type, name, description, url, concepts, source_id, status';

// Proyecciones explícitas del dashboard (sin SELECT * ni secretos).
const RAG_DASHBOARD_NODE_FIELDS = 'id, slug, title, short_description, long_description, structured_description, category, status, visibility, tags, stars, forks, db_engine, storage_tier, license, pricing_model, price_per_call, size_bytes, node_count, dimensions, top_k, is_competition, competition_prize, reward_pool_cents, created_at, updated_at, creator_id, parent_rag_id, accuracy, recall, entities, limitations, embedding_model, inference_model';

const RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS = 'id, inference_model, embedding_model, privacy_mode, adv_pricingModel:advanced->pricingModel, adv_pricePerCall:advanced->pricePerCall, adv_license:advanced->license, adv_isAgnostic:advanced->isAgnostic, adv_dailyChatLimitPerUser:advanced->dailyChatLimitPerUser, adv_ingestionProvider:advanced->ingestionModel->provider, adv_ingestionModel:advanced->ingestionModel->model';

const TOOL_PUBLIC_CARD_FIELDS = 'id, name, description, status';

const TOOL_OWNER_CARD_FIELDS = 'id, name, description, mcp_url, status';

const EVALUATION_DASHBOARD_FIELDS = 'id, resource_id, evaluation_model_id, provider, model_name, faithfulness, answer_relevance, context_precision, context_recall, delta_q, total_test_cases, evaluated_at';

const RAG_MCP_TOOL_CARD_FIELDS = 'rag_id, is_active, mcp_nodes(id, title, description, tool_name, tool_description, price_per_call_cents, creator_username, is_verified, runtime)';

// Proyección canónica de rag_nodes para ejecución (inferencia, workers, MCP, RAGAS y poda)
const RAG_NODE_EXECUTION_FIELDS = 'id, slug, title, creator_id, db_engine, storage_tier, top_k, embedding_model, dimensions, pricing_model, price_per_call';

// Campos seguros de rag_configs para listados (excluye neo4j_uri/user/password_enc, pinecone_api_key_enc, benchmarks, advanced)
const RAG_CONFIG_SAFE = 'id, rag_id, inference_model, embedding_model, privacy_mode';

// Campos de rag_configs que incluyen advanced (para endpoints de configuración del creador)
const RAG_CONFIG_WITH_ADVANCED = 'id, rag_id, inference_model, embedding_model, privacy_mode, advanced';

// Campos de rag_configs que incluyen credenciales Neo4j/Pinecone e infraestructura (solo para ingestión/inference/workers)
const RAG_CONFIG_CREDENTIALS = 'id, rag_id, inference_model, embedding_model, embedding_dimension, embedding_model_version, reference_model_id, neo4j_uri, neo4j_user, neo4j_password_enc, neo4j_database, pinecone_api_key_enc, pinecone_index_host, privacy_mode, advanced';

// Campos de transacción para historial (excluye datos internos voluminosos)
const TRANSACTION_SUMMARY_FIELDS = 'id, type, amount, description, created_at';

// Campos de evaluación para listado (excluye el JSONB pesado 'details')
const EVALUATION_RESULT_FIELDS = 'id, evaluated_at, model_name, faithfulness, answer_relevance, context_precision, context_recall, delta_q, total_test_cases';

// Campos de campaña para lectura (excluye creator_id y columnas internas; la
// lectura no es secreta — se expone en /top-competitions — pero no se sobre-trae)
const CAMPAIGN_SAFE_FIELDS = 'id, rag_id, start_date, end_date, prize_pool, locked_pool, status, created_at';

// Proyecciones seguras para consumer_api_keys (excluye provider_api_key_encrypted
// y el valor plano `api_key`; solo el prefijo legible — T3 del security plan + CU10/CU11).
const CONSUMER_API_KEY_SAFE = 'id, user_id, rag_id, name, api_key_prefix, provider_name, status, scopes, rate_limit_rpm, last_used_at, expires_at, revoked_at, created_at';

// Proyección completa de consumer_api_keys (incluye columna cifrada, sin valor plano)
const CONSUMER_API_KEY_WITH_CREDENTIALS = 'id, user_id, rag_id, name, api_key_prefix, provider_name, provider_api_key_encrypted, status, scopes, rate_limit_rpm, last_used_at, expires_at, revoked_at, created_at';

// Proyección explícita de sql_source_configs para ingesta SQL (sin SELECT *)
const SQL_SOURCE_CONFIG_INGEST_FIELDS = 'id, data_source_id, db_type, connection_string_enc, tables_to_ingest, column_mapping';

module.exports = {
    USER_PROFILE_FIELDS,
    RAG_NODE_SUMMARY,
    RAG_NODE_DETAIL_FIELDS,
    DATA_SOURCE_PUBLIC_FIELDS,
    RAG_DASHBOARD_NODE_FIELDS,
    RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS,
    TOOL_PUBLIC_CARD_FIELDS,
    TOOL_OWNER_CARD_FIELDS,
    EVALUATION_DASHBOARD_FIELDS,
    RAG_MCP_TOOL_CARD_FIELDS,
    RAG_NODE_EXECUTION_FIELDS,
    RAG_CONFIG_SAFE,
    RAG_CONFIG_WITH_ADVANCED,
    RAG_CONFIG_CREDENTIALS,
    TRANSACTION_SUMMARY_FIELDS,
    EVALUATION_RESULT_FIELDS,
    CAMPAIGN_SAFE_FIELDS,
    CONSUMER_API_KEY_SAFE,
    CONSUMER_API_KEY_WITH_CREDENTIALS,
    SQL_SOURCE_CONFIG_INGEST_FIELDS,
    /**
     * Convierte un título de RAG a un slug legible para IDs de modelo.
     * Ej: "Evaluación Basket Cuántico" → "evaluacion-basket-cuantico"
     * @param {string} title
     * @returns {string}
     */
    ragSlug: (title) => {
        if (!title) return 'rag';
        return title
            .toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // quita acentos
            .replace(/[^a-z0-9\s_-]/g, '')
            .trim()
            .replace(/[\s_]+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 40) || 'rag';
    },
};
