'use strict';

/**
 * @file DomainEntities.js
 * @description Catálogo central de Clases Entidad (`<<entity>>`) con método `new(data)`
 *   y métodos de persistencia/recuperación delegados a su repositorio/BD correspondiente,
 *   alineado 1 a 1 con los Diagramas de Clases y de Secuencia de `Refactor CU01.md` a `Refactor CU22.md`.
 */

const defaultSupabase = require('../lib/supabase');

class BaseEntity {
  constructor(data = {}) {
    if (data && typeof data === 'object') {
      Object.assign(this, data);
    }
  }

  /**
   * Crea una nueva instancia de la entidad (`new(data)` en UML).
   * @param {object} [data={}]
   * @returns {this}
   */
  static new(data = {}) {
    return new this(data);
  }

  toJSON() {
    return { ...this };
  }
}

class User extends BaseEntity {
  static get repository() {
    return require('../repositories/UserRepository');
  }

  static async findById(userId, opts = {}) {
    if (opts.supabase) {
      const { USER_PROFILE_FIELDS } = require('../lib/queryHelpers');
      const { data, error } = await opts.supabase
        .from('users')
        .select(opts.fields || USER_PROFILE_FIELDS)
        .eq('id', userId)
        .single();
      if (error && error.code === 'PGRST116') return null;
      if (error) throw error;
      return data ? User.new(data) : null;
    }
    const row = await this.repository.findById(userId);
    return row ? User.new(row) : null;
  }

  static async findByUsername(username) {
    const row = await this.repository.findByUsername(username);
    return row ? User.new(row) : null;
  }

  static async getUsername(userId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('users')
      .select('username')
      .eq('id', userId)
      .single();
    if (error && error.code === 'PGRST116') return null;
    if (error) throw error;
    return data?.username || null;
  }

  static async getCredits(userId) {
    return this.repository.getCredits(userId);
  }

  static async registerInitialProfile({ id, email, username }, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { USER_PROFILE_FIELDS } = require('../lib/queryHelpers');
    const profileFields = `${USER_PROFILE_FIELDS}, bio, email, location, website, pronouns, skills, github, twitter, linkedin, rags_created, contributions, trust_score, credits, created_at, contributor_mode`;
    const payload = {
      id,
      email,
      username,
      credits: 100,
      rags_created: 0,
      contributions: 0,
      avatar_style: 'bottts',
      avatar_seed: username,
    };

    const { data, error } = await client
      .from('users')
      .insert(payload)
      .select(profileFields)
      .single();

    if (error) {
      if (error.code === '23505') {
        return { alreadyExisted: true, user: User.new({ id }) };
      }
      throw error;
    }

    const row = data ? { ...data, contributions_count: data.contributions } : null;
    return { alreadyExisted: false, user: row ? User.new(row) : null };
  }

  static async awardBadge(userId, badgeType) {
    const badgeService = require('../services/BadgeService');
    return badgeService.awardBadge(userId, badgeType);
  }
}

class RagNode extends BaseEntity {
  static get repository() {
    return require('../repositories/RagNodeRepository');
  }

  static get campaignRepository() {
    return require('../repositories/CampaignRepository');
  }

  static async findById(ragId, opts = {}) {
    if (opts.campaignRepository) {
      const row = await opts.campaignRepository.getRagNode(ragId);
      return row ? RagNode.new(row) : null;
    }
    if (opts.supabase) {
      const { RAG_NODE_SUMMARY } = require('../lib/queryHelpers');
      const { data, error } = await opts.supabase
        .from('rag_nodes')
        .select(opts.fields || RAG_NODE_SUMMARY)
        .eq('id', ragId)
        .single();
      if (error && error.code === 'PGRST116') return null;
      if (error) throw error;
      return data ? RagNode.new(data) : null;
    }
    const row = await this.repository.findById(ragId, opts.fields);
    return row ? RagNode.new(row) : null;
  }

  static async findOwner(ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_nodes')
      .select('id, creator_id')
      .eq('id', ragId)
      .single();
    if (error && error.code === 'PGRST116') return null;
    if (error) return null;
    return data ? RagNode.new(data) : null;
  }

  static async verifyOwnership(ragId, userId, opts = {}) {
    if (opts.ragNodeRepository) {
      return opts.ragNodeRepository.verifyOwnership(ragId, userId);
    }
    return this.repository.verifyOwnership(ragId, userId);
  }

  static async create(ragData, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_nodes')
      .insert(ragData)
      .select()
      .single();
    if (error) throw error;
    return RagNode.new({ ...ragData, ...(data || {}) });
  }

  static async delete(ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('rag_nodes')
      .delete()
      .eq('id', ragId);
    if (error) throw error;
    return true;
  }

  static async addPromptAtomic(ragId, promptObj, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client.rpc('atomic_add_rag_prompt', {
      p_rag_id: ragId,
      p_prompt_obj: promptObj,
    });

    const isRpcMissing = error && (error.code === '42883' || error.code === 'PGRST202');
    if (error && !isRpcMissing) {
      throw error;
    }

    if (!error && Array.isArray(data)) {
      RagNode.new({ id: ragId, prompts: data });
      return data;
    }

    const { data: rag } = await client
      .from('rag_nodes')
      .select('prompts')
      .eq('id', ragId)
      .single();

    const prompts = [...(Array.isArray(rag?.prompts) ? rag.prompts : []), promptObj];
    const { data: updated, error: updErr } = await client
      .from('rag_nodes')
      .update({ prompts })
      .eq('id', ragId)
      .select('prompts')
      .single();
    if (updErr) throw updErr;
    RagNode.new({ id: ragId, prompts: updated.prompts });
    return updated.prompts;
  }

  static async removePromptAtomic(ragId, rawIdentifier, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const strIdentifier = String(rawIdentifier).trim();
    const isNumericIndex = /^\d+$/.test(strIdentifier);

    let targetPromptId = strIdentifier;

    if (isNumericIndex && !uuidRegex.test(strIdentifier)) {
      const numericIdx = parseInt(strIdentifier, 10);
      const { data: rag } = await client
        .from('rag_nodes')
        .select('prompts')
        .eq('id', ragId)
        .single();

      const currentPrompts = Array.isArray(rag?.prompts) ? rag.prompts : [];
      const itemAtIndex = currentPrompts[numericIdx];
      if (itemAtIndex && itemAtIndex.id) {
        targetPromptId = String(itemAtIndex.id);
      } else {
        const remaining = currentPrompts.filter((_, i) => i !== numericIdx);
        const { data: updated, error: updErr } = await client
          .from('rag_nodes')
          .update({ prompts: remaining })
          .eq('id', ragId)
          .select('prompts')
          .single();
        if (updErr) throw updErr;
        RagNode.new({ id: ragId, prompts: updated.prompts });
        return updated.prompts;
      }
    }

    const { data, error } = await client.rpc('atomic_remove_rag_prompt', {
      p_rag_id: ragId,
      p_prompt_id: targetPromptId,
    });

    const isRpcMissing = error && (error.code === '42883' || error.code === 'PGRST202');
    if (error && !isRpcMissing) {
      throw error;
    }

    if (!error && Array.isArray(data)) {
      RagNode.new({ id: ragId, prompts: data });
      return data;
    }

    const { data: rag } = await client
      .from('rag_nodes')
      .select('prompts')
      .eq('id', ragId)
      .single();

    const filtered = (Array.isArray(rag?.prompts) ? rag.prompts : []).filter(
      (p) => String(p?.id || '') !== targetPromptId
    );
    const { data: updated, error: updErr } = await client
      .from('rag_nodes')
      .update({ prompts: filtered })
      .eq('id', ragId)
      .select('prompts')
      .single();
    if (updErr) throw updErr;
    RagNode.new({ id: ragId, prompts: updated.prompts });
    return updated.prompts;
  }

  static async getReferenceModelId(ragId, opts = {}) {
    const repo = opts.campaignRepository || this.campaignRepository;
    return repo.getRagReferenceModelId(ragId);
  }

  static async updateCompetitionBadge(ragId, isCompetition, competitionPrize, opts = {}) {
    const repo = opts.campaignRepository || this.campaignRepository;
    await repo.updateRagCompetitionBadge(ragId, isCompetition, competitionPrize);
    return RagNode.new({
      id: ragId,
      is_competition: Boolean(isCompetition),
      competition_prize: competitionPrize,
    });
  }
}

class RagConfig extends BaseEntity {
  static get repository() {
    return require('../repositories/RagConfigRepository');
  }

  static async findByRagId(ragId, opts = {}) {
    if (opts.supabase) {
      const { RAG_CONFIG_WITH_ADVANCED } = require('../lib/queryHelpers');
      const { data, error } = await opts.supabase
        .from('rag_configs')
        .select(opts.fields || RAG_CONFIG_WITH_ADVANCED)
        .eq('rag_id', ragId)
        .single();
      if (error && error.code === 'PGRST116') return null;
      if (error) throw error;
      return data ? RagConfig.new(data) : null;
    }
    const row = await this.repository.findByRagId(ragId, opts.fields);
    return row ? RagConfig.new(row) : null;
  }

  static async create(configData, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_configs')
      .insert(configData)
      .select()
      .single();
    if (error) throw error;
    return RagConfig.new({ ...configData, ...(data || {}) });
  }

  static async getInfraConfig(ragId) {
    const { getRagNeo4jConfig } = require('../services/RagCrudService');
    return getRagNeo4jConfig(ragId);
  }
}

class Tool extends BaseEntity {
  static get repository() {
    return require('../repositories/ToolRepository');
  }

  static async create(ragId, toolRecord, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const payload = {
      rag_id: ragId,
      name: toolRecord.name || 'Sin Nombre',
      description: toolRecord.description || '',
      mcp_url: toolRecord.mcp_url,
      headers_enc: toolRecord.headers_enc ?? null,
      status: toolRecord.status || 'PROMOTED',
    };
    const { data, error } = await client
      .from('tools')
      .insert(payload)
      .select('id, rag_id, name, description, mcp_url, headers_enc, status')
      .single();
    if (error) throw error;
    return Tool.new({ ...payload, ...(data || {}) });
  }

  static async delete(ragId, toolId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('tools')
      .delete()
      .eq('id', toolId)
      .eq('rag_id', ragId);
    if (error) throw error;
    return true;
  }

  static async createBatch(toolsList, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client.from('tools').insert(toolsList);
    if (error) throw error;
    return Array.isArray(data) ? data.map((t) => Tool.new(t)) : toolsList.map((t) => Tool.new(t));
  }
}

class Skill extends BaseEntity {
  static get repository() {
    return require('../repositories/SkillRepository');
  }

  static async create(ragId, skillRecord, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const payload = {
      rag_id: ragId,
      name: String(skillRecord.name).trim(),
      description: skillRecord.description || '',
      content: skillRecord.content,
    };
    const { data, error } = await client
      .from('skills')
      .insert(payload)
      .select('id, rag_id, name, description, content')
      .single();
    if (error) throw error;
    return Skill.new({ ...payload, ...(data || {}) });
  }

  static async delete(ragId, skillId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('skills')
      .delete()
      .eq('id', skillId)
      .eq('rag_id', ragId);
    if (error) throw error;
    return true;
  }

  static async createBatch(skillsList, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client.from('skills').insert(skillsList);
    if (error) throw error;
    return Array.isArray(data) ? data.map((s) => Skill.new(s)) : skillsList.map((s) => Skill.new(s));
  }
}

class DataSource extends BaseEntity {
  static async findByIdAndRag(sourceId, ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('data_sources')
      .select(opts.fields || 'id, type, rag_id, source_id, name, status')
      .eq('id', sourceId)
      .eq('rag_id', ragId)
      .single();
    if (error && error.code === 'PGRST116') return null;
    if (error) throw error;
    return data ? DataSource.new(data) : null;
  }

  static async findBySourceId(ragId, sourceId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('data_sources')
      .select('id')
      .eq('rag_id', ragId)
      .eq('source_id', sourceId)
      .maybeSingle();
    if (error) throw error;
    return data ? DataSource.new(data) : null;
  }

  static async create(payload, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('data_sources')
      .insert(payload)
      .select('id')
      .single();
    if (error) throw error;
    return DataSource.new({ ...payload, ...(data || {}) });
  }

  static async updateStatus(sourceId, status, errorMsg = null, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('data_sources')
      .update({ status, error: errorMsg })
      .eq('id', sourceId);
    if (error) throw error;
  }
}

class SqlSourceConfig extends BaseEntity {
  static async create(payload, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('sql_source_configs')
      .insert(payload)
      .select()
      .single();
    if (error) throw error;
    return SqlSourceConfig.new({ ...payload, ...(data || {}) });
  }

  static async findByDataSourceId(sourceId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('sql_source_configs')
      .select(opts.fields || 'id, ingestion_status')
      .eq('data_source_id', sourceId)
      .single();
    if (error && error.code === 'PGRST116') return null;
    if (error) return null;
    return data ? SqlSourceConfig.new(data) : null;
  }

  static async updateStatusById(id, ingestionStatus, lastError = null, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('sql_source_configs')
      .update({ ingestion_status: ingestionStatus, last_error: lastError })
      .eq('id', id);
    if (error) throw error;
  }

  static async updateStatusByDataSourceId(sourceId, ingestionStatus, lastError = null, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('sql_source_configs')
      .update({ ingestion_status: ingestionStatus, last_error: lastError })
      .eq('data_source_id', sourceId);
    if (error) throw error;
  }

  static async updateIngestionStatus(sourceId, ingestionStatus, vectorIds = [], opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('sql_source_configs')
      .update({
        ingestion_status: ingestionStatus,
        last_ingested_vector_ids: vectorIds,
      })
      .eq('data_source_id', sourceId);
    if (error && error.code !== '42P01') throw error;
  }
}

class ChunkRecord extends BaseEntity {
  static async findExistingHashes(ragId, hashes = [], opts = {}) {
    if (!ragId || !Array.isArray(hashes) || hashes.length === 0) return [];
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_chunk_hashes')
      .select('content_hash')
      .eq('rag_id', ragId)
      .in('content_hash', hashes);
    if (error && error.code !== '42P01') throw error;
    return Array.isArray(data)
      ? data.map((r) => String(r.content_hash || '').trim().toLowerCase()).filter(Boolean)
      : [];
  }

  static async saveChunkHashes(ragId, sourceId, hashes = [], opts = {}) {
    if (!ragId || !Array.isArray(hashes) || hashes.length === 0) return [];
    const client = opts.supabase || defaultSupabase;
    const rows = hashes.map((h) => ({
      rag_id: ragId,
      data_source_id: sourceId || null,
      content_hash: typeof h === 'string' ? h : h.content_hash,
      vector_id: typeof h === 'object' ? h.vector_id || null : null,
      embedding_dimension: typeof h === 'object' ? h.embedding_dimension || null : null,
      embedding_model_version: typeof h === 'object' ? h.embedding_model_version || null : null,
    }));
    const { data, error } = await client.from('rag_chunk_hashes').insert(rows);
    if (error && error.code !== '42P01') throw error;
    return data || rows;
  }
}
class RagMcpTool extends BaseEntity {
  static get repository() {
    return require('../repositories/McpToolRepository');
  }

  static async upsertAttachment(ragId, mcpNodeId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const payload = { rag_id: ragId, mcp_node_id: mcpNodeId, is_active: true };
    const { error } = await client
      .from('rag_mcp_tools')
      .upsert(payload, { onConflict: 'rag_id,mcp_node_id' });
    if (error) throw error;
    return RagMcpTool.new(payload).toJSON();
  }

  static async deleteAttachment(ragId, mcpNodeId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('rag_mcp_tools')
      .delete()
      .eq('rag_id', ragId)
      .eq('mcp_node_id', mcpNodeId);
    if (error) throw error;
    return true;
  }
}

class Campaign extends BaseEntity {
  static get repository() {
    return require('../repositories/CampaignRepository');
  }

  setState(state) {
    this.state = state;
    if (state && typeof state.getStateName === 'function') {
      this.status = state.getStateName();
    }
    return this;
  }

  static async findActiveByRag(ragId, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const rows = await repo.findActiveCampaignsByRag(ragId);
    return Array.isArray(rows) ? rows.map((r) => Campaign.new(r)) : [];
  }

  static async create(campaignData, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const row = await repo.createCampaign(campaignData);
    return Campaign.new(row);
  }

  static async delete(campaignId, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    return repo.deleteCampaign(campaignId);
  }

  static async findById(campaignId, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const row = await repo.findCampaignById(campaignId);
    return row ? Campaign.new(row) : null;
  }

  static async updateStatus(campaignId, status, requestorId = null, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    if (status === 'settling') {
      const row = await repo.transitionToSettling(campaignId, requestorId);
      return row ? Campaign.new(row) : null;
    }
    await repo.updateStatus(campaignId, status);
    return Campaign.new({ id: campaignId, status });
  }

  static async touchUpdatedAt(campaignId, nowIso, opts = {}, extraFields = {}) {
    const repo = opts.campaignRepository || this.repository;
    return repo.touchUpdatedAt(campaignId, nowIso, extraFields);
  }

  static async findExpiredActiveOrScheduled(nowIso, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const rows = await repo.findExpiredActiveOrScheduled(nowIso);
    return Array.isArray(rows) ? rows.map((r) => Campaign.new(r)) : [];
  }

  static async findStuckEvaluatingBetween(min30agoIso, min15agoIso, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const rows = await repo.findStuckEvaluatingBetween(min30agoIso, min15agoIso);
    return Array.isArray(rows) ? rows.map((r) => Campaign.new(r)) : [];
  }

  static async findStuckEvaluatingBefore(min30agoIso, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const rows = await repo.findStuckEvaluatingBefore(min30agoIso);
    return Array.isArray(rows) ? rows.map((r) => Campaign.new(r)) : [];
  }

  static async lockFundsAtomic(creatorId, amount, campaignId, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    return repo.rpcAtomicLockCampaignFunds({ creatorId, amount, campaignId });
  }

  static async settleAtomic(params, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    return repo.rpcAtomicSettleCampaign(params);
  }

  static async findLatestSafeByRag(ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { CAMPAIGN_SAFE_FIELDS } = require('../lib/queryHelpers');
    const { data, error } = await client
      .from('campaigns')
      .select(CAMPAIGN_SAFE_FIELDS)
      .eq('rag_id', ragId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      error.statusCode = 500;
      throw error;
    }
    return data ? Campaign.new(data).toJSON() : null;
  }
}

class EscrowHold extends BaseEntity {
  static get repository() {
    return require('../repositories/CampaignRepository');
  }

  static async createAtomic(params, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client.rpc('atomic_create_escrow_hold', {
      p_user_id: params.userId,
      p_amount: params.amount,
      p_rag_id: params.ragId,
      p_description: params.desc,
      p_idempotency_key: params.idempotencyKey,
    });
    if (error) throw error;
    return EscrowHold.new(data || params);
  }

  static async refundAtomic(holdId, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    return repo.rpcAtomicRefundEscrowHold({ holdId });
  }
}

class Contribution extends BaseEntity {
  static get repository() {
    return require('../repositories/CampaignRepository');
  }

  static async findApprovedByCampaign(campaign, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const rows = await repo.getApprovedContributions(campaign);
    return Array.isArray(rows) ? rows.map((r) => Contribution.new(r)) : [];
  }
}

class Transaction extends BaseEntity {}

class Notification extends BaseEntity {
  static get repository() {
    return require('../repositories/CampaignRepository');
  }

  static async createMany(notifications, opts = {}) {
    const repo = opts.campaignRepository || this.repository;
    const entities = Array.isArray(notifications)
      ? notifications.map((n) => Notification.new(n).toJSON())
      : [];
    await repo.insertNotifications(entities);
    return entities;
  }
}
class RagEvaluationModel extends BaseEntity {
  static get repository() {
    return require('../repositories/EvaluationRepository');
  }

  static async findModelById(evaluationModelId, ragId, resourceType = 'rag') {
    const row = await this.repository.findModelById(evaluationModelId, ragId, resourceType);
    return row ? RagEvaluationModel.new(row) : null;
  }

  static async findModelsByRag(ragId, resourceType = 'rag') {
    const rows = await this.repository.findModelsByRag(ragId, resourceType);
    return Array.isArray(rows) ? rows.map((r) => RagEvaluationModel.new(r)) : [];
  }

  static async listSafeByRag(ragId, resourceType = 'rag', opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_evaluation_models')
      .select('id, provider, model_name, created_at')
      .eq('resource_id', ragId)
      .eq('resource_type', resourceType)
      .order('created_at', { ascending: true });

    if (error) {
      error.statusCode = 500;
      throw error;
    }
    return Array.isArray(data) ? data.map((r) => RagEvaluationModel.new(r).toJSON()) : [];
  }

  static async createSafe(payload, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('rag_evaluation_models')
      .insert(payload)
      .select('id, provider, model_name, created_at')
      .single();

    if (error) {
      error.statusCode = 500;
      throw error;
    }
    return data ? RagEvaluationModel.new(data).toJSON() : null;
  }

  static async deleteByIdAndRag(modelId, ragId, resourceType = 'rag', opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { error } = await client
      .from('rag_evaluation_models')
      .delete()
      .eq('id', modelId)
      .eq('resource_id', ragId)
      .eq('resource_type', resourceType);

    if (error) {
      error.statusCode = 500;
      throw error;
    }
    return true;
  }
}

class RagEvaluationResult extends BaseEntity {
  static get repository() {
    return require('../repositories/EvaluationRepository');
  }

  static async create(resultData) {
    const saved = await this.repository.saveResult(resultData);
    return saved ? RagEvaluationResult.new({ ...resultData, ...saved }) : null;
  }

  static async listByRag(ragId, resourceType = 'rag', opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { EVALUATION_RESULT_FIELDS } = require('../lib/queryHelpers');
    const { data, error } = await client
      .from('rag_evaluation_results')
      .select(EVALUATION_RESULT_FIELDS)
      .eq('resource_id', ragId)
      .eq('resource_type', resourceType)
      .order('evaluated_at', { ascending: false });

    if (error) {
      error.statusCode = 500;
      throw error;
    }
    return Array.isArray(data) ? data.map((r) => RagEvaluationResult.new(r).toJSON()) : [];
  }

  static async findDetailByIdAndRag(resultId, ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { EVALUATION_RESULT_FIELDS } = require('../lib/queryHelpers');
    const detailFields = `${EVALUATION_RESULT_FIELDS}, resource_id, resource_type, evaluation_model_id, provider, strategy_profile, job_id, campaign_id, previous_faithfulness, previous_answer_relevance, previous_context_precision, previous_context_recall, details`;

    const { data, error } = await client
      .from('rag_evaluation_results')
      .select(detailFields)
      .eq('id', resultId)
      .eq('resource_id', ragId)
      .single();

    if (error || !data) return null;
    return RagEvaluationResult.new(data).toJSON();
  }
}

class ObservationRecord extends BaseEntity {
  static get repository() {
    return require('../repositories/ObservationRepository');
  }

  static async create(record) {
    const saved = await this.repository.create(record);
    return saved ? ObservationRecord.new(saved) : null;
  }
}

class UtilitySignal extends BaseEntity {
  static get repository() {
    return require('../repositories/SignalRepository');
  }

  static async createBatch(signals) {
    const rows = await this.repository.createBatch(signals);
    return Array.isArray(rows) ? rows.map((r) => UtilitySignal.new(r)) : [];
  }
}

class UtilityLedgerEntry extends BaseEntity {
  static get repository() {
    return require('../repositories/UtilityLedgerRepository');
  }

  static async listByRag(ragId) {
    const rows = await this.repository.listByRag(ragId);
    return Array.isArray(rows) ? rows.map((r) => UtilityLedgerEntry.new(r)) : [];
  }

  static async upsertEntry(entry) {
    const saved = await this.repository.upsertEntry(entry);
    return saved ? UtilityLedgerEntry.new(saved) : null;
  }

  static async accumulateEvidence(evidence) {
    return this.repository.accumulateEvidence(evidence);
  }
}

class UtilityDecision extends BaseEntity {
  static get repository() {
    return require('../repositories/UtilityDecisionRepository');
  }

  static async listByRag(ragId, status) {
    const rows = await this.repository.listByRag(ragId, status);
    return Array.isArray(rows) ? rows.map((r) => UtilityDecision.new(r)) : [];
  }

  static async listAudit(ragId) {
    const rows = await this.repository.listAudit(ragId);
    return Array.isArray(rows) ? rows.map((r) => UtilityDecision.new(r)) : [];
  }

  static async create(decision) {
    const saved = await this.repository.recordDecision(decision);
    return saved ? UtilityDecision.new(saved) : null;
  }

  static async updateStatus(decisionId, updates) {
    return this.repository.update(decisionId, updates);
  }
}

class PendingKnowledgeItem extends BaseEntity {
  static get repository() {
    return require('../repositories/PendingItemRepository');
  }

  static async findById(pendingId) {
    const row = await this.repository.findById(pendingId);
    return row ? PendingKnowledgeItem.new(row) : null;
  }

  static async listByRag(ragId, status) {
    const rows = await this.repository.listByRag(ragId, status);
    return Array.isArray(rows) ? rows.map((r) => PendingKnowledgeItem.new(r)) : [];
  }

  static async create(item) {
    const saved = await this.repository.create(item);
    return saved ? PendingKnowledgeItem.new(saved) : null;
  }

  setState(state) {
    this.state = state;
    return this;
  }
}
class McpNode extends BaseEntity {
  static get repository() {
    return require('../repositories/McpNodeRepository').mcpNodeRepository;
  }

  static async findById(nodeId, opts = {}) {
    if (opts.supabase) {
      const { data, error } = await opts.supabase
        .from('mcp_nodes')
        .select(opts.fields || 'id, visibility, creator_id, is_active')
        .eq('id', nodeId)
        .single();
      if (error || !data) return null;
      return McpNode.new(data);
    }
    const row = await this.repository.findById(nodeId);
    return row ? McpNode.new(row) : null;
  }

  static async findCreatorId(nodeId) {
    return this.repository.findCreatorId(nodeId);
  }

  static async existsByToolName(toolName, excludeNodeId = null) {
    return this.repository.existsByToolName(toolName, excludeNodeId);
  }

  static async create(payload) {
    const row = await this.repository.create(payload);
    return row ? McpNode.new(row) : null;
  }

  static async update(nodeId, payload) {
    const row = await this.repository.update(nodeId, payload);
    return row ? McpNode.new(row) : null;
  }

  static async delete(nodeId) {
    return this.repository.delete(nodeId);
  }

  static async findPublicPaginated(limit = 20, offset = 0) {
    const res = await this.repository.findPublicPaginated(limit, offset);
    return {
      rows: Array.isArray(res?.rows) ? res.rows.map((r) => McpNode.new(r)) : [],
      total: res?.total || 0,
    };
  }

  static async searchPublicPaginated(safeTerm, limit = 20, offset = 0) {
    const res = await this.repository.searchPublicPaginated(safeTerm, limit, offset);
    return {
      rows: Array.isArray(res?.rows) ? res.rows.map((r) => McpNode.new(r)) : [],
      total: res?.total || 0,
    };
  }

  static async findRecentUsageStats(nodeId, limit = 50) {
    return this.repository.findRecentUsageStats(nodeId, limit);
  }

  static async incrementMetricsAtomic(mcpNodeId, revenueDeltaCents = 0, currentNode = null) {
    return this.repository.incrementMetricsAtomic(mcpNodeId, revenueDeltaCents, currentNode);
  }
}

class McpUsageLog extends BaseEntity {
  static get repository() {
    return require('../repositories/McpNodeRepository').mcpNodeRepository;
  }

  static get voteRepository() {
    return require('../repositories/McpVoteRepository');
  }

  static async createFreeUsageLog(logData) {
    return this.repository.createFreeUsageLog(logData);
  }

  static async updateUsageLogSuccess(usageLogId, details) {
    return this.repository.updateUsageLogSuccess(usageLogId, details);
  }

  static async getUsageByUserWindow(mcpNodeId, windowDays = 30, limit = 500) {
    const voteRepo = this.voteRepository;
    if (voteRepo && typeof voteRepo.getUsageByUserWindow === 'function') {
      return voteRepo.getUsageByUserWindow(mcpNodeId, windowDays, limit);
    }
    const since = new Date(Date.now() - windowDays * 86400000).toISOString();
    const { data, error } = await defaultSupabase
      .from('mcp_usage_log')
      .select('caller_user_id, status, output_json, created_at')
      .eq('mcp_node_id', mcpNodeId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return Array.isArray(data) ? data.map((row) => McpUsageLog.new(row)) : [];
  }
}

class McpSecurityAuditLog extends BaseEntity {
  static async create(auditEntry, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('mcp_security_audit_log')
      .insert(auditEntry)
      .select()
      .single();
    if (error) throw error;
    return McpSecurityAuditLog.new({ ...auditEntry, ...(data || {}) });
  }
}

class McpVote extends BaseEntity {}
class ConsumerApiKey extends BaseEntity {
  static get repository() {
    return require('../repositories/ApiKeyRepository');
  }

  static async countActiveByUserAndRag(userId, ragId) {
    return this.repository.countActiveByUserAndRag(userId, ragId);
  }

  static async listSafeByUserAndRag(userId, ragId) {
    const rows = await this.repository.listSafeByUserAndRag(userId, ragId);
    return Array.isArray(rows) ? rows.map((row) => ConsumerApiKey.new(row)) : [];
  }

  static async create(keyRecord) {
    const row = await this.repository.saveKey(keyRecord);
    return row ? ConsumerApiKey.new(row) : null;
  }

  static async softRevoke(keyId, userId, ragId) {
    const row = await this.repository.revokeKey(keyId, userId, ragId);
    return row ? ConsumerApiKey.new(row) : null;
  }

  static async findActiveByHash(apiKeyHash) {
    const row = await this.repository.findActiveByHash(apiKeyHash);
    return row ? ConsumerApiKey.new(row) : null;
  }
}

class AuditLog extends BaseEntity {
  static async create(auditRecord, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('audit_logs')
      .insert(auditRecord)
      .select()
      .single();
    if (error) throw error;
    return AuditLog.new({ ...auditRecord, ...(data || {}) });
  }
}
class RagStar extends BaseEntity {}
class ForkLike extends BaseEntity {}
class Discussion extends BaseEntity {}
class DiscussionReply extends BaseEntity {}
class RagScript extends BaseEntity {}
class ScriptVote extends BaseEntity {}
class DocFeedback extends BaseEntity {}
class AdminSession extends BaseEntity {}
class CompanyTreasury extends BaseEntity {}
class ManualExpense extends BaseEntity {}
class CompanyAsset extends BaseEntity {}
class OperationalCost extends BaseEntity {}
class KpiProjection extends BaseEntity {}
class PayPalPayment extends BaseEntity {}
class CatalogFilterSpec extends BaseEntity {}
class ModelDescriptor extends BaseEntity {}

class ChatSession extends BaseEntity {
  static async findByIdAndRag(sessionId, ragId, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('chat_sessions')
      .select(opts.fields || 'id, rag_id, user_id, status')
      .eq('id', sessionId)
      .eq('rag_id', ragId)
      .maybeSingle();
    if (error) throw error;
    return data ? ChatSession.new(data) : null;
  }

  static async create(payload, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('chat_sessions')
      .insert(payload)
      .select('id')
      .single();
    if (error) throw error;
    return ChatSession.new({ ...payload, ...(data || {}) });
  }

  static async touchUpdatedAt(sessionId, isoDate, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    await client
      .from('chat_sessions')
      .update({ updated_at: isoDate })
      .eq('id', sessionId);
  }

  static async listByUserAndRag(userId, ragId, limit = 50, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('chat_sessions')
      .select('id, rag_id, user_id, title, entry_point, status, created_at, updated_at')
      .eq('user_id', userId)
      .eq('rag_id', ragId)
      .order('updated_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return Array.isArray(data) ? data.map((row) => ChatSession.new(row)) : [];
  }
}

class ChatMessage extends BaseEntity {
  static async listBySession(sessionId, limit = 20, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const { data, error } = await client
      .from('chat_messages')
      .select(opts.fields || 'role, content')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true })
      .limit(limit);
    if (error && opts.throwOnError) throw error;
    return Array.isArray(data) ? data.map((row) => ChatMessage.new(row)) : [];
  }

  static async listDetailedBySession(sessionId, limit = 200, opts = {}) {
    return this.listBySession(sessionId, limit, {
      ...opts,
      fields: 'id, session_id, escrow_hold_id, role, content, tool_calls, retrieved_context, react_iterations, prompt_tokens, completion_tokens, total_tokens, cost_cents, created_at',
      throwOnError: true,
    });
  }

  static async insertPair(messages, opts = {}) {
    const client = opts.supabase || defaultSupabase;
    const entities = (messages || []).map((m) => (m instanceof ChatMessage ? m.toJSON() : ChatMessage.new(m).toJSON()));
    await client.from('chat_messages').insert(entities);
  }
}

const { attachCommunityEntityMethods } = require('./CommunityEntities');
attachCommunityEntityMethods({
  RagNode,
  RagStar,
  ForkLike,
  Discussion,
  DiscussionReply,
  RagScript,
  ScriptVote,
});

module.exports = {
  BaseEntity,
  User,
  RagNode,
  RagConfig,
  Tool,
  Skill,
  DataSource,
  SqlSourceConfig,
  ChunkRecord,
  RagMcpTool,
  Campaign,
  EscrowHold,
  Contribution,
  Transaction,
  Notification,
  RagEvaluationModel,
  RagEvaluationResult,
  ObservationRecord,
  UtilitySignal,
  UtilityLedgerEntry,
  UtilityDecision,
  PendingKnowledgeItem,
  McpNode,
  McpUsageLog,
  McpSecurityAuditLog,
  McpVote,
  ConsumerApiKey,
  AuditLog,
  RagStar,
  ForkLike,
  Discussion,
  DiscussionReply,
  RagScript,
  ScriptVote,
  DocFeedback,
  AdminSession,
  CompanyTreasury,
  ManualExpense,
  CompanyAsset,
  OperationalCost,
  KpiProjection,
  PayPalPayment,
  CatalogFilterSpec,
  ModelDescriptor,
  ChatSession,
  ChatMessage,
};
