/**
 * SOLERTIS — Shared API types.
 *
 * These mirror the Sequelize models that the backend will expose:
 *   - `User`              → /backend/models/User.js
 *   - `RagNode`           → /backend/models/RagNode.js
 *   - `RagConfig`         → /backend/models/RagConfig.js
 *   - `Tool`              → /backend/models/Tool.js
 *   - `DataSource`        → /backend/models/DataSource.js
 *   - `Contribution`      → (new model for the RLHF contribution flow)
 *   - `Wallet` / `Transaction` → (new model for the payment gateway)
 *
 * Keep these in sync with the backend's serialization layer so the frontend
 * can consume the JSON responses without manual reshaping.
 *
 * NOTE on Supabase: even though Supabase exposes a PostgREST endpoint, the
 * brain.cortex architecture routes every call through the Express backend
 * (Gatekeeping + JWT validation). These types therefore describe the JSON
 * shape returned by the Express controllers, NOT the raw Supabase rows.
 */

import type { Role } from "@/data/rags";

/* ===========================
 * User
 * =========================== */

export interface ApiUser {
  id: string;
  username: string;
  email: string;
  headline: string;
  bio: string;
  location: string;
  website: string;
  avatar_style: string;
  avatar_seed: string;
  avatar_url: string | null;
  preferred_role: Role;
  pronouns: string;
  skills: string[];
  socials: {
    github: string;
    twitter: string;
    linkedin: string;
  };
  /** Wallet balance in USD. */
  credits: number;
  rags_created: number;
  contributions_count: number;
  created_at: string;
  badges?: string[];
}

/* ===========================
 * RagNode + RagConfig + Tools + DataSources
 * =========================== */

export interface ApiRagNode {
  id: string;
  slug?: string;
  storage_tier?: "byodb" | "aura_personal" | "render_community";
  size_bytes?: number;
  node_count?: number;
  owner_id: string;
  title?: string;
  name: string;
  parent_rag_id?: string;
  short_description: string;
  long_description: string;
  category: string;
  status: "online" | "degraded" | "syncing" | "archived";
  db_engine: string;
  tags: string[];
  stars: number;
  forks: number;
  is_featured: boolean;
  is_competition: boolean;
  competition_prize: string | null;
  accuracy: number | null;
  recall: number | null;
  /** Epoch millis of last update. */
  updated_at: string;
  /** Visibility: public or private. */
  visibility: "public" | "private";
  /** Structured description with sub-fields. */
  structured_description?: {
    generalDescription?: string;
    specializationAreas?: string[];
    recommendedUses?: string[];
    limitations?: string[];
    otherDetails?: string;
  } | null;
  /** @deprecated Eliminado del control de acceso; opcional por retrocompatibilidad de payload. */
  allowed_roles?: Role[];
  config: ApiRagConfig;
  tools: ApiTool[];
  communityMcpTools?: any[];
  data_sources: ApiDataSource[];
  prompts: { label: string; text: string }[];
  limitations?: string[];
  skills?: ApiSkill[];
}

export interface ApiSkill {
  id: string;
  rag_id: string;
  name: string;
  description?: string;
  content: string;
  created_at: string;
}

export interface ApiRagConfig {
  id: string;
  embedding_model: string;
  inference_model: string;
  dimensions: number;
  top_k: number;
  entities: string;
  /** Stored encrypted on the server, never sent back to the client. */
  has_credentials: boolean;
  /** Additional fields returned by getRagById */
  neo4j_uri?: string;
  neo4j_user?: string;
  advanced?: Record<string, any>;
  benchmarks?: any;
  privacy_mode?: boolean;
}

export interface ApiTool {
  id: string;
  name: string;
  description: string;
  mcp_url: string;
  headers: Record<string, string> | string | null;
  status: string;
}

export interface ApiSqlSourceConfig {
  id?: string;
  db_type: 'postgresql' | 'mysql' | 'mssql';
  tables_to_ingest: string[];
  ingestion_status: 'pending' | 'ingesting' | 'ingested' | 'failed';
  column_mapping?: Record<string, any> | null;
}

export interface ApiDataSource {
  id: string;
  source_id?: string;
  type?: 'static_file' | 'sql_db';
  name: string;
  description: string;
  concepts: string;
  /** Path or filename of the ingested file. */
  url?: string;
  status?: string;
  error?: string | null;
  sql_source_config?: ApiSqlSourceConfig | null;
}



/* ===========================
 * Contribution (RLHF)
 * =========================== */

export interface ApiContribution {
  id: string;
  rag_id: string;
  question_id: string;
  question: string;
  answer: string;
  contributor_id: string;
  contributor_username: string;
  status: "pending" | "ingesting" | "approved" | "rejected";
  created_at: string;
}

/* ===========================
 * Wallet & payments
 * =========================== */

export interface ApiTransaction {
  id: string;
  user_id: string;
  amount: number;
  type:
    | "deposit"
    | "consumption"
    | "bounty_payout"
    | "refund"
    | "creator_earnings"
    | "campaign_lock"
    | "campaign_refund"
    | "campaign_reward"
    | "mcp_debit"
    | "mcp_credit"
    | "mcp_refund";
  description: string;
  created_at: string;
}

/* ===========================
 * Notifications (CU04)
 * =========================== */

export interface ApiNotification {
  id: string;
  user_id: string;
  title: string;
  message: string;
  type: string;
  metadata?: Record<string, unknown> | null;
  read_at: string | null;
  created_at: string;
}

/* ===========================
 * Dashboard / list responses
 * =========================== */

export interface ApiDiscussion {
  id: string;
  rag_id: string;
  title: string;
  description: string;
  status: "hot" | "solved" | "pinned" | "active";
  tags: string[];
  votes: number;
  replies_count: number;
  created_at: string;
  updated_at: string;
  users: {
    id: string;
    username: string;
    avatar_seed: string;
    avatar_style: string;
    avatar_url: string | null;
  };
}

export interface ApiDiscussionComment {
  id: string;
  discussion_id: string;
  content: string;
  created_at: string;
  users: {
    id: string;
    username: string;
    avatar_seed: string;
    avatar_style: string;
    avatar_url: string | null;
  };
}

/* ===========================
 * Dashboard / list responses
 * =========================== */

export interface ApiRagScript {
  id: string;
  rag_id: string;
  title: string;
  content: string;
  votes: number;
  created_at: string;
  updated_at: string;
  users: {
    id: string;
    username: string;
    avatar_seed: string;
    avatar_style: string;
    avatar_url: string | null;
  };
}

export interface ApiDashboardResponse {
  message: string;
  count: number;
  data: ApiRagNode[];
}

/* ===========================
 * Chat (Neo4jInferenceService)
 * =========================== */

export interface ApiChatRequest {
  message: string;
  rag_id?: string;
  /** Si el nodo RAG es agnóstico, el consumidor provee su propio modelo de inferencia. */
  consumer_model?: string;
  /** API Key del proveedor elegido por el consumidor (solo para nodos agnósticos). */
  consumer_api_key?: string;
  /** Proveedor del modelo seleccionado por el consumidor (openai, deepseek, claude). */
  consumer_provider?: string;
  /** ID de sesión persistente multi-turno (CU08). */
  session_id?: string;
  /** Solicita persistencia de sesión cuando aún no existe session_id. */
  persist_session?: boolean;
  /** Habilita streaming SSE (`text/event-stream`). */
  stream?: boolean;
}

export interface ApiChatSession {
  id: string;
  rag_id: string;
  user_id: string;
  title: string;
  entry_point: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ApiChatHistoryMessage {
  id: string;
  session_id: string;
  escrow_hold_id?: string | null;
  role: "user" | "assistant" | "system";
  content: string;
  tool_calls?: unknown;
  retrieved_context?: RetrievedContextItem[] | null;
  react_iterations?: number;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  cost_cents?: number | null;
  created_at: string;
}

export interface RetrievedContextItem {
  data_id: string | null;
  content: string;
  lifecycle: string;
  benchmark_state: string;
}

export interface ApiChatResponse {
  message: string;
  data: {
    answer: string;
    session_id?: string;
    context?: Array<{ id: unknown; text?: string; content?: string }>;
    retrieved_context?: RetrievedContextItem[];
    metrics?: {
      latency_ms: number;
      tokens_used: number;
      neo4j_nodes_traversed: number;
      context_found: boolean;
      inference_model: string;
      cypher_executed: string;
    };
  };
}



/* ===========================
 * Standard API error shape
 * (matches /backend/middleware/errorHandler.js)
 * =========================== */

export interface ApiError {
  message: string;
  error: string;
  mensaje: string;
  statusCode: number;
  timestamp: string;
  path: string;
}

/* ===========================
 * RAGAS Evaluation Detail
 * (shapes for GET /api/rags/:id/eval-detail/:resultId)
 * Accessible only by the RAG node creator.
 * =========================== */

/**
 * Detalle de un caso de prueba individual dentro de una evaluación RAGAS.
 * Almacenado como JSONB en rag_evaluation_results.details[].
 */
export interface EvalDetailItem {
  testCaseId: string | null;
  question: string;
  groundTruth: string | null;
  generatedAnswer: string;
  contexts: string[];
  faithfulness: number | null;
  answerRelevance: number | null;
  contextPrecision: number | null;
  contextRecall: number | null;
  contextsFound: number;
  nodesRetrieved: string[];
  sourceRagName?: string;
}

/**
 * Resultado completo de una evaluación RAGAS con detalle por caso de prueba.
 * Shape de la respuesta del endpoint GET /api/rags/:id/eval-detail/:resultId.
 */
export interface EvalDetailResult {
  id: string;
  rag_id: string;
  evaluation_model_id: string;
  provider: string;
  model_name: string;
  faithfulness: number;
  answer_relevance: number;
  context_precision: number;
  context_recall: number;
  delta_q: number | null;
  total_test_cases: number;
  evaluated_at: string;
  /** Array de detalles por caso de prueba (JSONB) */
  details: EvalDetailItem[];
}

// ── Community Benchmarks ────────────────────────────────────────────────

export interface CommunityBenchmarkSearchResult {
  resource_id: string;
  resource_name: string;
  resource_type: 'rag' | 'factory';
  creator_id: string;
  owner_username: string;
  owner_avatar_style: string;
  test_count: number;
}

export interface CommunityBenchmarkRef {
  id: string;
  sourceRagId: string;
  sourceRagName: string;
  importedAt: string;
}

/* ===========================
 * Continuous Learning Acquisition (Módulo de Adquisición de Aprendizaje Continuo)
 * Contrato: docs/continuous-learning-acquisition-technical/02-frontend.md §2.2
 * =========================== */

/** Estado de ciclo de vida de un dato en el libro mayor. */
export type DataLifecycle = "untested" | "flagged" | "confirmed" | "pruned";

/** Estado de benchmark de un dato. */
export type BenchmarkState = "benchmark-useful" | "benchmark-rejected" | "untested";

/** Estado del ciclo de vida de un pendiente (cola de captura). */
export type PendingLifecycle = "untested" | "flagged" | "confirmed" | "discarded";

/** Fase de despliegue del módulo (E0–E3). */
export type UtilityPhase = "e0" | "e1" | "e2" | "e3";

/** Veredicto de un voto MCP. */
export type McpVerdict = "like" | "dislike";

/** Agregado de votos de un MCP (sin desglose por usuario). */
export interface McpVoteSummary {
  mcp_node_id: string;
  likes: number;
  dislikes: number;
  neutral: number;
  total_uses: number;
  non_operational: boolean;
  wilson_lower: number;
}

/** Configuración del módulo por nodo (rag_configs.advanced). */
export interface UtilityConfig {
  utilityJudgeEnabled: boolean;
  autoCaptureEnabled: boolean;
  utilityPhase: UtilityPhase;
  utilitySamplingRate: number;
  utilityQuorumK: number;
  utilityUndoWindowDays: number;
  utilityDecayHalfLifeDays: number;
  utilityNeutralUses: number;
  utilityVoteHysteresisWindows: number;
  pendingExpirationDays: number;
  pendingMaxItems: number;
  rewardPerConfirmedCents: number;
  utilityAutoAction: boolean;
}

/** Ítem del libro mayor de utilidad (contractor de presentación). */
export interface ApiDataLedgerItem {
  data_id: string;
  lifecycle: DataLifecycle;
  benchmark_state: BenchmarkState;
  positive_evidence: number;
  negative_evidence: number;
  corroborating_users: number;
  last_evidence_at: string | null;
  confidence: number;
}

/** Decisión de utilidad (consolidar/podar/votar). */
export interface ApiUtilityDecision {
  id: string;
  rag_id: string;
  item_id: string;
  item_type: string;
  action: "consolidate" | "prune" | "vote" | "promote" | "discard";
  status: "suggested" | "executed" | "undone" | "expired";
  evidence: unknown[];
  restore_payload?: unknown;
  actor_user_id: string | null;
  created_at: string;
  executed_at?: string | null;
  expires_at?: string | null;
}

/** Panel de utilidad (GET /api/rags/:id/utility). */
export interface ApiUtilityPanel {
  analyzed_at: string;
  items: ApiDataLedgerItem[];
  suggested_decisions: ApiUtilityDecision[];
  caps: { quorumK: number; undoDays: number };
}

/** Pendiente de la cola de captura (proyección sin identidad del originador). */
export interface ApiPendingItem {
  id: string;
  rag_id: string;
  content: string;
  lifecycle: PendingLifecycle;
  provenance: {
    session_id: string | null;
    origin: string;
    tool_id: string | null;
    source_label: string | null;
  };
  captured_at: string;
  age_days: number;
  priority: number;
}

/** Cola de pendientes (GET /api/rags/:id/pending). */
export interface ApiPendingQueue {
  items: ApiPendingItem[];
  caps: { maxPending: number; ttlDays: number };
  captureEnabled: boolean;
}

/** Voto MCP individual (propio). */
export interface ApiMcpVote {
  id: string;
  user_id: string;
  mcp_node_id: string;
  verdict: McpVerdict;
  confidence: number;
  windows: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

/** Estadísticas del creador de un MCP (sin desglose por usuario). */
export interface ApiMcpCreatorStats extends McpVoteSummary {
  trend_30d: { likes: number; dislikes: number; total_votes: number };
}

