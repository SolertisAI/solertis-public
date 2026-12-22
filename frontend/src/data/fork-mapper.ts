import { genId } from "@/data/create-rag";
import type { ApiRagNode } from "@/types/api";
import type { CreateRagForm } from "@/data/create-rag";

export function apiRagToForkForm(parent: ApiRagNode): Partial<CreateRagForm> {
  const adv = (parent.config as any)?.advanced || {};

  const infModel = adv.inferenceModel;
  const embModel = adv.embeddingModel;
  const ingModel = adv.ingestionModel;
  const jdgModel = adv.judgeModel;

  return {
    shortDescription: parent.short_description || "",

    structuredDescription: {
      generalDescription: parent.structured_description?.generalDescription ?? '',
      specializationAreas: parent.structured_description?.specializationAreas ?? [''],
      recommendedUses: parent.structured_description?.recommendedUses ?? [''],
      limitations: parent.structured_description?.limitations ?? [''],
      otherDetails: parent.structured_description?.otherDetails ?? '',
    },

    tags: parent.tags || [],

    tools: (parent.tools || []).map(t => ({
      id: genId('tool'),
      name: t.name || '',
      mcpUrl: t.mcp_url || '',
      headers: t.headers ? (typeof t.headers === 'string' ? t.headers : JSON.stringify(t.headers)) : '',
      description: t.description || '',
    })),

    staticSources: ((parent as any).dataSources || parent.data_sources || [])
      .filter(s => s.type === 'static_file')
      .map(s => ({
        id: genId('static'),
        fileName: s.url || '',
        sourceId: s.source_id || '',
        name: s.name || '',
        description: s.description || '',
        concepts: s.concepts || '',
      })),

    sqlSources: ((parent as any).dataSources || parent.data_sources || [])
      .filter(s => s.type === 'sql_db')
      .map(s => {
        const sqlCfg = s.sql_source_config;
        return {
          id: genId('sql'),
          name: s.name || '',
          description: s.description || '',
          concepts: s.concepts || '',
          host: '',
          port: '',
          database: '',
          username: '',
          password: '',
          dbType: sqlCfg?.db_type || 'postgresql',
          tablesToIngest: Array.isArray(sqlCfg?.tables_to_ingest)
            ? sqlCfg.tables_to_ingest.join(', ')
            : '',
          columnMapping: sqlCfg?.column_mapping
            ? JSON.stringify(sqlCfg.column_mapping)
            : '',
        };
      }),

    skills: (parent.skills || []).map(s => ({
      id: genId('skill'),
      name: s.name || '',
      description: s.description || '',
      content: s.content || '',
    })),

    license: (adv.license as CreateRagForm['license']) || 'MIT',

    pricingModel: (adv.pricingModel as CreateRagForm['pricingModel']) || 'free',
    pricePerCall: adv.pricePerCall || 0,

    inferenceModel: infModel ? {
      provider: infModel.provider || 'agnostic',
      model: (infModel.provider === 'agnostic' || infModel.model?.toLowerCase() === 'agnostic') 
        ? 'Agnostic' 
        : (infModel.model || ''),
      temperature: infModel.temperature ?? 0.3,
      apiKey: '',
    } : undefined,

    embeddingModel: embModel ? {
      provider: embModel.provider || 'gemini',
      model: embModel.model || 'gemini-embedding-001',
      temperature: embModel.temperature ?? 0.0,
      apiKey: '',
      dimensions: embModel.dimensions || 768,
    } : undefined,

    ingestionModel: ingModel ? {
      provider: ingModel.provider || 'deepseek',
      model: ingModel.model || 'deepseek-chat',
      temperature: ingModel.temperature ?? 0.0,
      apiKey: '',
    } : undefined,

    judgeModel: jdgModel ? {
      id: genId('judge'),
      provider: jdgModel.provider || 'deepseek',
      modelName: jdgModel.modelName || 'deepseek-chat',
      apiKey: '',
    } : undefined,

    ragasMetrics:
      adv.ragasEnabledMetrics ||
      (typeof adv.ragasMetrics?.faithfulness === 'boolean' ? adv.ragasMetrics : null) || {
        faithfulness: true,
        answerRelevance: true,
        contextPrecision: true,
        contextRecall: true,
      },

    dbEngine: (parent.db_engine === 'Neo4j' || parent.db_engine === 'Pinecone')
      ? parent.db_engine as 'Neo4j' | 'Pinecone'
      : undefined,

    neo4jUrl: (parent.config as any)?.neo4j_uri || '',
    neo4jUser: (parent.config as any)?.neo4j_user || '',
  };
}
