export type WorkspaceMode = "tecnico" | "contribuidor" | "consumidor";
/** @deprecated Alias temporal; usar WorkspaceMode. */
export type Role = WorkspaceMode;
export type RagStatus = "online" | "degraded";
export type RagCategory =
  | "fintech"
  | "research"
  | "security"
  | "legal"
  | "code"
  | "science"
  | "marketing"
  | "general";

export interface SqlSourceConfig {
  id?: string;
  dbType: 'postgresql' | 'mysql' | 'mssql' | string;
  tablesToIngest: string[];
  ingestionStatus: 'pending' | 'ingesting' | 'ingested' | 'consolidated' | 'rejected' | 'failed' | string;
  columnMapping?: Record<string, any> | null;
  lastError?: string | null;
}

export interface RagSource {
  id?: string;
  type?: 'static_file' | 'sql_db';
  name: string;
  description: string;
  concepts: string;
  url?: string;
  status?: 'pending' | 'uploading' | 'ingesting' | 'syncing' | 'completed' | 'failed';
  error?: string | null;
  sqlSourceConfig?: SqlSourceConfig | null;
}

export interface RagMetric {
  label: string;
  value: number;
  unit?: string;
  trend: "up" | "down" | "stable";
}

export interface PruningSuggestion {
  chunkId: string;
}

export interface PruningSuggestions {
  analyzedAt: string;
  totalNodes: number;
  candidates: PruningSuggestion[];
  minHitRate: number;
  applied: boolean;
  appliedAt?: string;
}

export interface RagNetwork {
  id: string;
  title: string;
  shortDescription: string;
  longDescription: string;
  category: RagCategory;
  owner: string;
  creatorId?: string;
  ownerAvatarSeed: string;
  ownerAvatarStyle?: string;
  ownerAvatarUrl?: string | null;
  stars: number;
  forks: number;
  status: RagStatus;
  visibility?: "public" | "private";
  dbEngine: "Neo4j" | "SQLite" | "PostgreSQL" | "Qdrant" | "Pinecone" | "Weaviate";
  embeddingModel: string;
  inferenceModel: string;
  dimensions: number;
  topK: number;
  entities: string;
  tags: string[];
  updatedAgo: string;
  tools: ({ id?: string; name: string; description?: string; mcp_url?: string; headers?: any; status?: string } | string)[];
  communityMcpTools?: any[];
  metrics: RagMetric[];
  sources: RagSource[];
  prompts: { label: string; text: string }[];
  featured?: boolean;
  isCompetition?: boolean;
  competitionPrize?: string;
  rewardPoolCents?: number;
  activeCampaign?: {
    id: string;
    start_date: string;
    end_date: string;
    prize_pool: number;
    locked_pool?: number;
    status: string;
  } | null;
  campaignEndDate?: string;
  campaignStartDate?: string;
  accuracy?: number | null;
  recall?: number | null;
  advancedModels?: {
    inferenceModel?: { provider?: string; model: string; temperature: number; apiKey: string };
    ingestionModel?: { provider?: string; model: string; temperature: number; apiKey: string };
    embeddingModel?: { provider?: string; model: string; temperature: number; apiKey: string; dimensions?: number };
    judgeModel?: { provider: string; modelName: string; apiKey: string };
  };
  pricingModel?: "free" | "paid";
  pricePerCall?: number;
  dailyChatLimitPerUser?: number;
  cypherRetrievalEnabled?: boolean;
  cypherInstructions?: string;
  limitations?: string[];
  ingestionModel?: string;
  ragasMetrics?: {
    faithfulness: boolean;
    answerRelevance: boolean;
    contextPrecision: boolean;
    contextRecall: boolean;
  };
  structuredDescription?: {
    generalDescription?: string;
    specializationAreas?: string[];
    recommendedUses?: string[];
    limitations?: string[];
    otherDetails?: string;
  } | null;
  skills?: {
    id: string;
    name: string;
    description: string;
    content: string;
  }[];
  license?: string;
  slug?: string;
  storageTier?: "byodb" | "render_community";
  sizeBytes?: number;
  nodeCount?: number;
  evaluationModels?: {
    id: string;
    provider: string;
    model_name: string;
    created_at: string;
  }[];
  evaluationResults?: {
    id: string;
    evaluation_model_id: string;
    provider: string;
    model_name: string;
    faithfulness: number;
    answer_relevance: number;
    context_precision: number;
    context_recall: number;
    delta_q: number | null;
    total_test_cases: number;
    details: any;
    evaluated_at: string;
  }[];
  benchmarks?: {
    test_cases: { id: string; question: string; ground_truth: string }[];
    community?: { id: string; sourceRagId: string; sourceRagName: string; importedAt: string }[];
  } | null;
  pruningSuggestions?: PruningSuggestions | null;
}

export const WORKSPACE_MODES: { id: WorkspaceMode; label: string; color: string }[] = [
  { id: "tecnico", label: "Técnico", color: "var(--accent-cyan)" },
  { id: "contribuidor", label: "Especialista / Contribuidor", color: "var(--accent-green)" },
  { id: "consumidor", label: "Consumidor", color: "var(--accent-violet)" },
];

/** @deprecated Alias temporal; usar WORKSPACE_MODES. */
export const ROLES = WORKSPACE_MODES;

export function formatTimeAgo(dateStr: string): string {
  if (!dateStr) return "recently";
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return dateStr;
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 0) return "recently";
  const diffSecs = Math.floor(diffMs / 1000);
  if (diffSecs < 60) return "recently";
  const diffMins = Math.floor(diffSecs / 60);
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function snakeToCamelRag(apiRag: any): RagNetwork {
  const config = Array.isArray(apiRag.config) ? apiRag.config[0] : apiRag.config;

  return {
    id: apiRag.id,
    slug: apiRag.slug || apiRag.id,
    storageTier:
      apiRag.storage_tier === "render_community" || config?.advanced?.storageTier === "render_community"
        ? "render_community"
        : "byodb",
    sizeBytes: Number(apiRag.size_bytes || 0),
    nodeCount: Number(apiRag.node_count || 0),
    title: apiRag.title || apiRag.name || apiRag.id,
    shortDescription: apiRag.short_description || "",
    longDescription: apiRag.long_description || "",
    category: (apiRag.category as RagCategory) || "general",
    owner: apiRag.creator?.username || "Unknown",
    creatorId: apiRag.creator_id || apiRag.creator?.id || undefined,
    ownerAvatarSeed: apiRag.creator?.avatar_seed || apiRag.creator?.username || "Unknown",
    ownerAvatarStyle: apiRag.creator?.avatar_style || undefined,
    ownerAvatarUrl: apiRag.creator?.avatar_url || null,
    stars: apiRag.stars || 0,
    forks: apiRag.forks || 0,
    status: (apiRag.status as RagStatus) || "online",
    visibility: apiRag.visibility || "public",
    dbEngine: (apiRag.db_engine as any) || "Neo4j",
    embeddingModel: config?.embedding_model || apiRag.embedding_model || "unknown",
    inferenceModel: config?.advanced?.inferenceModel?.model || config?.inference_model || apiRag.inference_model || "unknown",
    ingestionModel: config?.advanced?.ingestionModel?.model || "Gemini 2.5 Flash",
    dimensions: apiRag.dimensions || 1536,
    topK: apiRag.top_k || 10,
    entities: apiRag.entities || "0",
    tags: apiRag.tags || [],
    updatedAgo: formatTimeAgo(apiRag.updated_at || apiRag.created_at),
    tools: apiRag.tools || [],
    communityMcpTools: apiRag.communityMcpTools || apiRag.community_mcp_tools || [],
    metrics: [],
    sources: (apiRag.data_sources || apiRag.dataSources || []).map((s: any) => {
      const sqlRaw = s.sql_source_config || s.sqlSourceConfig;
      const sqlCfg = Array.isArray(sqlRaw) ? sqlRaw[0] : sqlRaw;
      const sqlIngestStatus = sqlCfg?.ingestion_status || sqlCfg?.ingestionStatus;
      const finalStatus = s.type === "sql_db" ? (sqlIngestStatus || s.status || "pending") : (s.status || "pending");

      return {
        id: s.id,
        type: s.type,
        name: s.name,
        description: s.description || "",
        concepts: s.concepts || "",
        url: s.url,
        status: finalStatus,
        error: s.error || null,
        sqlSourceConfig: sqlCfg
          ? {
              id: sqlCfg.id,
              dbType: sqlCfg.db_type || sqlCfg.dbType || "postgresql",
              tablesToIngest: sqlCfg.tables_to_ingest || sqlCfg.tablesToIngest || [],
              ingestionStatus: sqlIngestStatus || "pending",
              columnMapping: sqlCfg.column_mapping || sqlCfg.columnMapping || null,
              lastError: sqlCfg.last_error || sqlCfg.lastError || null,
            }
          : null,
      };
    }),
    prompts: apiRag.prompts || [],
    featured: !!apiRag.featured,
    isCompetition: !!apiRag.is_competition || !!apiRag.competition_prize || !!apiRag.activeCampaign || !!apiRag.active_campaign || (apiRag.reward_pool_cents ?? 0) > 0,
    competitionPrize: apiRag.competition_prize || undefined,
    rewardPoolCents: (() => {
      const cents = apiRag.reward_pool_cents;
      if (cents != null) return cents;
      const prize = apiRag.competition_prize;
      if (!prize) return 0;
      const raw = prize.replace(/[$,]/g, "").trim();
      const num = parseFloat(raw);
      if (isNaN(num)) return 0;
      if (/[kK]$/.test(raw)) return Math.round(num * 100000);
      if (/[mM]$/.test(raw)) return Math.round(num * 100000000);
      return Math.round(num * 100);
    })(),
    activeCampaign: apiRag.activeCampaign || apiRag.active_campaign || (Array.isArray(apiRag.campaigns) && apiRag.campaigns.length ? apiRag.campaigns[0] : null) || null,
    campaignEndDate: apiRag.activeCampaign?.end_date || apiRag.active_campaign?.end_date || apiRag.campaign_end_date || (Array.isArray(apiRag.campaigns) && apiRag.campaigns.length ? apiRag.campaigns[0]?.end_date : undefined),
    campaignStartDate: apiRag.activeCampaign?.start_date || apiRag.active_campaign?.start_date || apiRag.campaign_start_date || (Array.isArray(apiRag.campaigns) && apiRag.campaigns.length ? apiRag.campaigns[0]?.start_date : undefined),
    accuracy: apiRag.accuracy != null ? Number(apiRag.accuracy) : null,
    recall: apiRag.recall != null ? Number(apiRag.recall) : null,
    advancedModels: {
      inferenceModel: config?.advanced?.inferenceModel,
      ingestionModel: config?.advanced?.ingestionModel,
      embeddingModel: config?.advanced?.embeddingModel,
      judgeModel: config?.advanced?.judgeModel,
    },
    pricingModel: config?.advanced?.pricingModel || apiRag.pricing_model || "free",
    pricePerCall: config?.advanced?.pricePerCall || apiRag.price_per_call || 0,
    dailyChatLimitPerUser:
      Number.isInteger(Number(config?.advanced?.dailyChatLimitPerUser)) &&
      Number(config?.advanced?.dailyChatLimitPerUser) > 0
        ? Number(config.advanced.dailyChatLimitPerUser)
        : 0,
    cypherRetrievalEnabled: !!config?.advanced?.cypherRetrievalEnabled,
    cypherInstructions: config?.advanced?.cypherInstructions || "",
    ragasMetrics:
      config?.advanced?.ragasEnabledMetrics ||
      (typeof config?.advanced?.ragasMetrics?.faithfulness === "boolean"
        ? config.advanced.ragasMetrics
        : undefined),
    license: config?.advanced?.license || apiRag.license || "MIT",
    limitations: apiRag.limitations || [],
    structuredDescription: apiRag.structured_description || null,
    skills: (apiRag.skills || []).map((s: any) => ({
      id: s.id,
      name: s.name,
      description: s.description || "",
      content: s.content || "",
    })),
    benchmarks: config?.benchmarks || null,
    pruningSuggestions: apiRag.pruningSuggestions || config?.advanced?.pruning_suggestions || null,
    evaluationModels: apiRag.evaluationModels || [],
    evaluationResults: apiRag.evaluationResults?.length
      ? (apiRag.evaluationResults || []).map((r: any) => ({
          id: r.id,
          evaluation_model_id: r.evaluation_model_id,
          provider: r.provider,
          model_name: r.model_name,
          faithfulness: Number(r.faithfulness),
          answer_relevance: Number(r.answer_relevance),
          context_precision: Number(r.context_precision),
          context_recall: Number(r.context_recall),
          delta_q: r.delta_q != null ? Number(r.delta_q) : null,
          total_test_cases: Number(r.total_test_cases),
          details: r.details,
          evaluated_at: r.evaluated_at,
        }))
      : [],
  };
}
