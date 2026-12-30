'use strict';

/**
 * @file RagCrudService.js
 * @description Operaciones CRUD principales sobre RAG Nodes.
 *
 * Extraído de NodeManagerService.js (Fase 5 — SRP).
 * Responsabilidades: createRag, getPublicRags, getRagById, deleteRag,
 *   getForks, updateStatus, updateTopK, updateAbout, updateStructuredDescription,
 *   updateVisibility, updateBenchmarks, enrichWithCreatorAvatars,
 *   getTopCompetitions, getTopTrending, getRagNeo4jConfig.
 */

const supabase = require('../lib/supabase');
const crypto = require('crypto');
const { decrypt } = require('../lib/crypto');
const { encrypt } = require('../lib/crypto');
const { RAG_CONFIG_CREDENTIALS, RAG_NODE_DETAIL_FIELDS, DATA_SOURCE_PUBLIC_FIELDS } = require('../lib/queryHelpers');
const BenchmarkMapper = require('../domain/BenchmarkMapper');
const BenchmarkRepository = require('../repositories/BenchmarkRepository');
const evaluationRepository = require('../repositories/EvaluationRepository');
const { sanitizeRagNode } = require('./RagSanitizer');
const { encryptedToolHeadersDecorator } = require('./rag/EncryptedToolHeadersDecorator');
const { User, RagNode, RagConfig, Tool, Skill } = require('../domain/DomainEntities');
const catalogReadCacheProxy = require('../proxies/CatalogReadCacheProxy');
const { invalidateInferenceContext } = require('../lib/inferenceContextCache');
const { validateByodbNeo4jUriSync, validatePineconeHostSync } = require('./validationService');
const { verifyByodbEndpointAsync } = require('./Neo4jHelper');

/**
 * Defensa en profundidad: valida endpoints BYODB (Neo4j y Pinecone) de forma
 * síncrona + asíncrona (DNS SSRF) antes de persistir el agregado RAG.
 */
const assertByodbEndpointsSafe = async (ragNodePayload = {}, ragConfigPayload = {}) => {
    const storageTier = String(
        ragNodePayload?.storage_tier ||
        ragConfigPayload?.storage_tier ||
        ragConfigPayload?.advanced?.storageTier ||
        'byodb'
    ).trim().toLowerCase();

    if (storageTier === 'render_community') return;

    if (ragConfigPayload?.neo4j_uri) {
        validateByodbNeo4jUriSync(ragConfigPayload.neo4j_uri);
        await verifyByodbEndpointAsync({ uri: ragConfigPayload.neo4j_uri, targetDb: 'byodb' });
    }
    if (ragConfigPayload?.pinecone_index_host) {
        validatePineconeHostSync(ragConfigPayload.pinecone_index_host);
        await verifyByodbEndpointAsync(
            { pineconeIndexHost: ragConfigPayload.pinecone_index_host, targetDb: 'byodb' },
            { pineconeIndexHost: ragConfigPayload.pinecone_index_host }
        );
    }
};

// ─── Shared ownership check (delegated to RagNodeRepository) ─────────────────
const ragNodeRepository = require('../repositories/RagNodeRepository');
const verifyOwnership = (ragId, userId) => ragNodeRepository.verifyOwnership(ragId, userId);

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Enriches a list of RAGs with creator avatar data in a single batch query.
 * @param {object[]} rags
 * @returns {Promise<object[]>}
 */
const enrichWithCreatorAvatars = async (rags) => {
    if (!rags || rags.length === 0) return rags;
    const creatorIds = [...new Set(rags.map(r => r.creator_id).filter(Boolean))];
    if (creatorIds.length === 0) return rags;

    const { data: users } = await supabase
        .from('users')
        .select('id, username, avatar_style, avatar_seed, avatar_url')
        .in('id', creatorIds);

    if (!users) return rags;

    const userMap = {};
    users.forEach(u => { userMap[u.id] = u; });

    return rags.map(rag => {
        const user = userMap[rag.creator_id];
        if (user) {
            rag.creator = { id: user.id, username: user.username, avatar_style: user.avatar_style, avatar_seed: user.avatar_seed, avatar_url: user.avatar_url };
        }
        return rag;
    });
};

/**
 * Fetches fork counts for an array of RAG IDs using the DB RPC.
 * @param {string[]} ragIds
 * @returns {Promise<Record<string, number>>}
 */
const buildForksMap = async (ragIds) => {
    if (!ragIds || ragIds.length === 0) return {};
    const { data: forkCounts, error } = await supabase.rpc('get_fork_counts', { p_rag_ids: ragIds });
    const forksMap = {};
    if (!error && forkCounts) {
        forkCounts.forEach(f => { forksMap[f.rag_id] = Number(f.fork_count) || 0; });
    }
    return forksMap;
};

// ─── CRUD Functions ───────────────────────────────────────────────────────────

/**
 * Persiste el agregado RAG completo de forma atómica vía RPC `atomic_create_rag_aggregate`
 * (1 sola transacción ACID compatible con Supavisor Transaction Pooling).
 * Mantiene fallback controlado (Expand-and-Contract) únicamente si la RPC no existe
 * aún en entornos legacy o mocks de tests anteriores (`42883`/`PGRST202` o retorno null sin error).
 *
 * @param {object} aggregate - Resultado de `RagNodeBuilder.build()` o `{ ragNode, ragConfig, tools, skills, dataSources, mcpTools, evalModels, contributorQuestions }`
 * @param {string} creator_id
 * @param {object} [deps]
 * @returns {Promise<{ ragNode: object, ragConfig: object, atomic: boolean }>}
 */
const createRagAggregate = async (aggregate, creator_id, deps = {}) => {
    const db = deps.supabaseClient || supabase;

    if (!creator_id) {
        const error = new Error(
            'No se puede crear un RAG Node sin un creator_id válido. ' +
            'El usuario autenticado debe estar correctamente identificado.'
        );
        error.statusCode = 401;
        error.code = 'MISSING_CREATOR_ID';
        throw error;
    }

    const ragNodePayload = {
        ...(aggregate.ragNode || aggregate.ragData || {}),
        creator_id,
    };
    const ragConfigPayload = { ...(aggregate.ragConfig || aggregate.configData || {}) };
    await assertByodbEndpointsSafe(ragNodePayload, ragConfigPayload);
    const toolsPayload = Array.isArray(aggregate.tools) ? aggregate.tools : [];
    const skillsPayload = Array.isArray(aggregate.skills) ? aggregate.skills : [];
    const dataSourcesPayload = Array.isArray(aggregate.dataSources) ? aggregate.dataSources : [];
    const mcpToolsPayload = Array.isArray(aggregate.mcpTools) ? aggregate.mcpTools : [];
    const evalModelsPayload = Array.isArray(aggregate.evalModels) ? aggregate.evalModels : [];
    const contributorQuestions = Array.isArray(aggregate.contributorQuestions)
        ? aggregate.contributorQuestions
        : [];

    // 1. Intentar persistencia atómica vía RPC `atomic_create_rag_aggregate`
    const { data: rpcData, error: rpcError } = await db.rpc('atomic_create_rag_aggregate', {
        p_rag_node: ragNodePayload,
        p_rag_config: ragConfigPayload,
        p_tools: toolsPayload,
        p_skills: skillsPayload,
        p_data_sources: dataSourcesPayload,
        p_mcp_tools: mcpToolsPayload,
        p_eval_models: evalModelsPayload,
    });

    const isRpcMissing =
        rpcError && (rpcError.code === '42883' || rpcError.code === 'PGRST202');

    if (rpcError && !isRpcMissing) {
        throw rpcError;
    }

    if (!rpcError && rpcData && rpcData.success && rpcData.rag_id) {
        const ragNode = RagNode.new({
            ...ragNodePayload,
            id: rpcData.rag_id,
            created_at: ragNodePayload.created_at || new Date().toISOString(),
        });
        const ragConfig = RagConfig.new({
            ...ragConfigPayload,
            id: rpcData.config_id || null,
            rag_id: rpcData.rag_id,
        });

        // Tareas de contribución personalizadas (no incluidas en atomic_create_rag_aggregate)
        if (contributorQuestions.length > 0) {
            const taskId = `task-${ragNode.id.substring(0, 8)}-${crypto.randomUUID().substring(0, 8)}`;
            const { error: taskError } = await db.from('contribution_tasks').insert({
                id: taskId,
                rag_id: ragNode.id,
                category: ragNode.category || 'custom',
                title: 'Evaluación Personalizada',
                description: 'Preguntas definidas por el creador del nodo RAG',
            });
            if (taskError) throw taskError;

            const questionsToInsert = contributorQuestions.map((q, idx) => ({
                id: `q-${taskId}-${idx}`,
                task_id: taskId,
                text: q.text,
                placeholder: q.placeholder || 'Responde aquí...',
            }));
            const { error: qError } = await db.from('contribution_questions').insert(questionsToInsert);
            if (qError) throw qError;
        }

        const username = await User.getUsername(creator_id, { supabase: db });
        ragNode.creator = username ? { username } : null;

        await catalogReadCacheProxy.invalidateCatalog();
        return { ragNode, ragConfig, atomic: true };
    }

    // 2. Fallback Expand-and-Contract (solo cuando la RPC no está disponible en mocks legacy)
    const legacyRagData = {
        ...ragNodePayload,
        tools: toolsPayload,
        skills: skillsPayload,
        dataSources: dataSourcesPayload,
        communityMcpIds: mcpToolsPayload.map((m) => m.mcp_node_id || m),
        evaluationModels: evalModelsPayload,
        contributorQuestions,
    };
    const legacyResult = await _createRagLegacy(legacyRagData, ragConfigPayload, creator_id, db);
    await catalogReadCacheProxy.invalidateCatalog();
    return { ...legacyResult, atomic: false };
};

/**
 * Fallback legacy para entornos de test con mocks de `supabase.from` sin RPC implementada.
 * @private
 */
const _createRagLegacy = async (ragData, configData, creator_id, db = supabase) => {
    await assertByodbEndpointsSafe(ragData, configData);
    // 1. Crear el nodo principal a través de la entidad RagNode
    const ragNode = await RagNode.create({
        creator_id,
        parent_rag_id: ragData.parent_rag_id || null,
        title: ragData.title,
        short_description: ragData.short_description || null,
        long_description: ragData.long_description || null,
        structured_description: ragData.structured_description || null,
        category: ragData.category || ragData.domain || 'General',
        limitations: ragData.limitations || [],
        prompts: ragData.prompts || [],
        status: ragData.status || 'online',
        visibility: ragData.visibility || 'public',
        tags: ragData.tags || [],
        db_engine: ragData.db_engine || 'Neo4j',
        dimensions: ragData.dimensions || 1536,
        top_k: ragData.top_k || 5,
        is_competition: ragData.is_competition || false,
        competition_prize: ragData.competition_prize || null,
    }, { supabase: db });

    // 2. Crear la configuración técnica a través de la entidad RagConfig
    const configInsert = {
        rag_id: ragNode.id,
        inference_model: configData.inference_model,
        embedding_model: configData.embedding_model,
        embedding_dimension: configData.embedding_dimension || ragData.dimensions || 1536,
        embedding_model_version: configData.embedding_model_version || configData.embedding_model || null,
        mid_mapping: configData.mid_mapping || {},
        encryption_key_version: configData.encryption_key_version || 1,
        benchmarks: configData.benchmarks || null,
        advanced: configData.advanced || null,
        privacy_mode: configData.privacy_mode || 'NONE',
    };

    if (ragData.db_engine === 'Pinecone') {
        configInsert.pinecone_api_key_enc = configData.pinecone_api_key_enc || null;
        configInsert.pinecone_index_host = configData.pinecone_index_host || null;
    } else {
        configInsert.neo4j_uri = configData.neo4j_uri || null;
        configInsert.neo4j_user = configData.neo4j_user || null;
        configInsert.neo4j_password_enc = configData.neo4j_password_enc || null;
        configInsert.neo4j_database = configData.neo4j_database || null;
    }

    let ragConfig;
    try {
        ragConfig = await RagConfig.create(configInsert, { supabase: db });
    } catch (configError) {
        await RagNode.delete(ragNode.id, { supabase: db });
        throw configError;
    }

    // 3. Crear herramientas (Tools) con cifrado en headers_enc vía entidad Tool
    if (Array.isArray(ragData.tools) && ragData.tools.length > 0) {
        const toolsToInsert = ragData.tools
            .filter(t => t.name || t.mcpUrl || t.mcp_url)
            .map(t => ({
                rag_id: ragNode.id,
                name: t.name || 'Sin Nombre',
                description: t.description || '',
                mcp_url: t.mcpUrl || t.mcp_url || '',
                headers_enc: t.headers_enc || encryptedToolHeadersDecorator.prepareSecureHeaders(t.headers),
                status: t.status || 'PROMOTED',
            }));

        if (toolsToInsert.length > 0) {
            try {
                await Tool.createBatch(toolsToInsert, { supabase: db });
            } catch (toolsError) {
                await RagNode.delete(ragNode.id, { supabase: db });
                throw toolsError;
            }
        }
    }

    // 3b. Crear vinculaciones de MCP Tools comunitarios
    if (Array.isArray(ragData.communityMcpIds) && ragData.communityMcpIds.length > 0) {
        const mcpToolsToInsert = ragData.communityMcpIds.map(mcpNodeId => ({
            rag_id: ragNode.id,
            mcp_node_id: mcpNodeId,
            is_active: true
        }));

        const { error: mcpErr } = await db.from('rag_mcp_tools').insert(mcpToolsToInsert);
        if (mcpErr) {
            console.warn(`[RagCrudService] Advertencia al vincular communityMcpIds para RAG ${ragNode.id}:`, mcpErr.message);
        }
    }

    // 4. Crear fuentes de datos (Data Sources)
    if (Array.isArray(ragData.dataSources) && ragData.dataSources.length > 0) {
        const sourcesToInsert = ragData.dataSources.map(s => ({
            rag_id: ragNode.id,
            type: s.type || 'static_file',
            source_id: s.source_id || '',
            name: s.name || 'Sin Nombre',
            description: s.description || '',
            concepts: s.concepts || '',
            url: s.url || '',
            refresh_rate: s.refresh_rate || null,
            jinja_template: s.jinja_template || null,
        }));

        const { error: sourcesError } = await db.from('data_sources').insert(sourcesToInsert);
        if (sourcesError) { await RagNode.delete(ragNode.id, { supabase: db }); throw sourcesError; }
    }

    // 5. Crear tareas de contribución personalizadas
    if (Array.isArray(ragData.contributorQuestions) && ragData.contributorQuestions.length > 0) {
        const taskId = `task-${ragNode.id.substring(0, 8)}-${crypto.randomUUID().substring(0, 8)}`;

        const { error: taskError } = await db.from('contribution_tasks').insert({
            id: taskId,
            rag_id: ragNode.id,
            category: ragNode.category || 'custom',
            title: 'Evaluación Personalizada',
            description: 'Preguntas definidas por el creador del nodo RAG'
        });
        if (taskError) { await RagNode.delete(ragNode.id, { supabase: db }); throw taskError; }

        const questionsToInsert = ragData.contributorQuestions.map((q, idx) => ({
            id: `q-${taskId}-${idx}`,
            task_id: taskId,
            text: q.text,
            placeholder: q.placeholder || 'Responde aquí...'
        }));
        const { error: qError } = await db.from('contribution_questions').insert(questionsToInsert);
        if (qError) { await RagNode.delete(ragNode.id, { supabase: db }); throw qError; }
    }

    // 6. Crear habilidades (Skills) vía entidad Skill
    if (Array.isArray(ragData.skills) && ragData.skills.length > 0) {
        const skillsToInsert = ragData.skills
            .filter(s => s.name && s.content)
            .map(s => ({ rag_id: ragNode.id, name: s.name, description: s.description || '', content: s.content }));

        if (skillsToInsert.length > 0) {
            try {
                await Skill.createBatch(skillsToInsert, { supabase: db });
            } catch (skillsError) {
                await RagNode.delete(ragNode.id, { supabase: db });
                throw skillsError;
            }
        }
    }

    // 7. Crear modelos de evaluación
    if (Array.isArray(ragData.evaluationModels) && ragData.evaluationModels.length > 0) {
        const evalModelsToInsert = ragData.evaluationModels
            .filter(m => m.provider && (m.modelName || m.model_name) && (m.apiKey || m.api_key_enc))
            .map(m => ({
                resource_id: ragNode.id,
                resource_type: 'rag',
                provider: m.provider,
                model_name: m.modelName || m.model_name,
                api_key_enc: m.api_key_enc || encrypt(m.apiKey)
            }));

        if (evalModelsToInsert.length > 0) {
            const { error: evalModelsError } = await db.from('rag_evaluation_models').insert(evalModelsToInsert);
            if (evalModelsError) { await RagNode.delete(ragNode.id, { supabase: db }); throw evalModelsError; }
        }
    }

    // 8. Obtener el username del creador para la respuesta vía entidad User
    if (creator_id) {
        const username = await User.getUsername(creator_id, { supabase: db });
        ragNode.creator = username ? { username } : null;
    }

    return { ragNode, ragConfig };
};

const pickCampaignMap = (campaigns) => {
    const campaignMap = {};
    if (Array.isArray(campaigns)) {
        campaigns.forEach((c) => {
            if (!campaignMap[c.rag_id]) {
                campaignMap[c.rag_id] = c;
            } else if (c.status === 'active' && campaignMap[c.rag_id].status !== 'active') {
                campaignMap[c.rag_id] = c;
            }
        });
    }
    return campaignMap;
};

const hydrateDashboardRags = (rows, maps, requestingUserId = null) => {
    const { forksMap = {}, evalMap = {}, campaignMap = {}, mcpMap = {} } = maps || {};
    return (rows || []).map((rag) => {
        const isOwner = Boolean(requestingUserId && rag.creator_id === requestingUserId);
        const sanitized = sanitizeRagNode(rag, { isOwner });
        sanitized.tools = (sanitized.tools || []).filter((t) => t.status === 'PROMOTED');
        sanitized.forks = forksMap[rag.id] || 0;
        sanitized.evaluationResults = evalMap[rag.id] || [];
        sanitized.communityMcpTools = mcpMap[rag.id] || [];
        sanitized.activeCampaign = campaignMap[rag.id] || null;
        sanitized.campaign_end_date = campaignMap[rag.id]?.end_date || null;
        return sanitized;
    });
};

/**
 * Superpone los RAGs (públicos y privados) del propietario autenticado con vista
 * `{ isOwner: true }` sobre el snapshot público cacheado, sin mutar `publicRags`.
 * Si el usuario no posee RAGs, retorna `publicRags` con 0 queries de enriquecimiento.
 *
 * @param {object[]} publicRags
 * @param {string|null} ownerUserId
 * @returns {Promise<object[]>}
 */
const applyOwnerDashboardOverlay = async (publicRags, ownerUserId) => {
    if (!ownerUserId) return publicRags || [];

    const ownedRows = await ragNodeRepository.findOwnedDashboardRows(ownerUserId);
    if (!ownedRows || ownedRows.length === 0) {
        return publicRags || [];
    }

    const ownedMaps = await ragNodeRepository.fetchDashboardEnrichmentMaps(ownedRows.map((r) => r.id));
    const sanitizedOwned = hydrateDashboardRags(ownedRows, ownedMaps, ownerUserId);
    const ownedIdSet = new Set(sanitizedOwned.map((r) => r.id));

    return [
        ...sanitizedOwned,
        ...(publicRags || []).filter((r) => !ownedIdSet.has(r.id)),
    ].sort((a, b) => (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0));
};

/**
 * Obtiene todos los RAGs públicos + los privados del creador autenticado.
 * No invoca `catalogReadCacheProxy.getOrFetch*` internamente para evitar re-entrada.
 * @param {string|null} requestingUserId
 * @returns {Promise<object[]>}
 */
const getPublicRags = async (requestingUserId = null) => {
    if (requestingUserId) {
        const publicRags = await getPublicRags(null);
        return applyOwnerDashboardOverlay(publicRags, requestingUserId);
    }

    const publicRows = await ragNodeRepository.findPublicDashboardRows();
    const maps = await ragNodeRepository.fetchDashboardEnrichmentMaps(publicRows.map((r) => r.id));
    return hydrateDashboardRags(publicRows, maps, null);
};

/**
 * Obtiene el detalle completo de un RAG por ID.
 * @param {string} ragId
 * @param {string|null} requestingUserId
 * @returns {Promise<object|null>}
 */
const getRagById = async (ragIdOrSlug, requestingUserId = null) => {
    const DETAIL_SELECT = `
        ${RAG_NODE_DETAIL_FIELDS},
        creator:users!creator_id (id, username, avatar_style, avatar_seed, avatar_url),
        config:rag_configs (id, inference_model, embedding_model, advanced, privacy_mode, neo4j_uri, neo4j_user, benchmarks),
        dataSources:data_sources (id, type, name, description, url, concepts, source_id, status, error, sql_source_config:sql_source_configs (id, db_type, tables_to_ingest, ingestion_status, column_mapping)),
        tools:tools (id, name, description, mcp_url, status),
        skills:skills (id, name, description, content)
    `;

    // D19: Carga exclusiva de metadatos seguros de configuración, excluyendo credenciales cifradas (neo4j_password_enc, pinecone_api_key_enc)
    let { data: rag, error } = await supabase
        .from('rag_nodes')
        .select(DETAIL_SELECT)
        .eq('id', ragIdOrSlug)
        .single();

    if ((!rag || (error && error.code === 'PGRST116')) && ragIdOrSlug) {
        const bySlug = await supabase
            .from('rag_nodes')
            .select(DETAIL_SELECT)
            .eq('slug', String(ragIdOrSlug).toLowerCase())
            .maybeSingle();
        if (!bySlug.error && bySlug.data) {
            rag = bySlug.data;
            error = null;
        }
    }

    if (error && error.code !== 'PGRST116') throw error;
    if (!rag) return null;

    const ragId = rag.id;
    const isOwner = Boolean(requestingUserId && rag.creator_id === requestingUserId);

    if (rag.visibility === 'private' && rag.creator_id !== requestingUserId) return null;

    // Contar únicamente forks públicos (o los del propio solicitante) — sin filtrar
    // existencia de forks privados a terceros.
    let forkQuery = supabase
        .from('rag_nodes')
        .select('id', { count: 'exact', head: true })
        .eq('parent_rag_id', ragId);
    if (isOwner) {
        forkQuery = forkQuery.or(`visibility.eq.public,creator_id.eq.${requestingUserId}`);
    } else {
        forkQuery = forkQuery.eq('visibility', 'public');
    }
    const { count: realForks } = await forkQuery;

    const [{ data: evalModels }, { data: evalResults }, { data: communityMcpAssocs }, activeCampaignRes, latestPruningRes] = await Promise.all([
        supabase.from('rag_evaluation_models').select('id, provider, model_name, created_at').eq('resource_id', ragId).eq('resource_type', 'rag').order('created_at'),
        supabase.from('rag_evaluation_results').select('id, evaluation_model_id, provider, model_name, faithfulness, answer_relevance, context_precision, context_recall, delta_q, total_test_cases, evaluated_at').eq('resource_id', ragId).eq('resource_type', 'rag').order('evaluated_at', { ascending: false }),
        supabase.from('rag_mcp_tools').select('mcp_node_id, is_active, mcp_nodes(id, title, description, tool_name, tool_description, input_schema, output_schema, price_per_call_cents, creator_username, is_verified, runtime, endpoint_url)').eq('rag_id', ragId).eq('is_active', true),
        supabase.from('campaigns').select('id, rag_id, start_date, end_date, prize_pool, locked_pool, status').eq('rag_id', ragId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('graph_pruning_commands').select('id, strategy_name, status, target_nodes, total_dato_nodes:backup_snapshot->total_dato_nodes, created_at, executed_at').eq('rag_id', ragId).in('status', ['suggested', 'executed']).order('created_at', { ascending: false }).limit(1).maybeSingle()
    ]);

    const sanitized = sanitizeRagNode(rag, { isOwner });
    sanitized.tools = (sanitized.tools || []).filter(t => t.status === 'PROMOTED');
    sanitized.forks = realForks || 0;
    sanitized.evaluationModels = evalModels || [];
    sanitized.evaluationResults = evalResults || [];
    sanitized.communityMcpTools = (communityMcpAssocs || [])
        .map(a => a.mcp_nodes)
        .filter(Boolean)
        .map(mcp => {
            if (isOwner) return mcp;
            // No-owners/invitados: jamás exponer el endpoint_url interno del creador.
            if (!mcp || typeof mcp !== 'object') return mcp;
            const copy = { ...mcp };
            delete copy.endpoint_url;
            return copy;
        });
    // No-owners/invitados: ocultar fuentes aún en subida (estado transitorio interno).
    if (!isOwner && Array.isArray(sanitized.dataSources)) {
        sanitized.dataSources = sanitized.dataSources.filter(ds => ds?.status !== 'uploading');
    }
    sanitized.activeCampaign = activeCampaignRes?.data || null;
    sanitized.campaign_end_date = activeCampaignRes?.data?.end_date || null;
    const latestPruneCmd = latestPruningRes?.data || null;
    if (latestPruneCmd && isOwner) {
        const targetNodes = Array.isArray(latestPruneCmd.target_nodes) ? latestPruneCmd.target_nodes : [];
        const exactDatoTotal = Number(latestPruneCmd.total_dato_nodes ?? latestPruneCmd.backup_snapshot?.total_dato_nodes);
        const totalNodes = (Number.isFinite(exactDatoTotal) && exactDatoTotal > 0)
            ? exactDatoTotal
            : (Number(rag.node_count || 0) || targetNodes.length);
        sanitized.pruningSuggestions = {
            commandId: latestPruneCmd.id,
            strategyName: latestPruneCmd.strategy_name,
            analyzedAt: latestPruneCmd.created_at,
            totalNodes,
            candidates: targetNodes.map(id => ({ chunkId: id })),
            applied: latestPruneCmd.status === 'executed',
            appliedAt: latestPruneCmd.executed_at || null,
            prunedCount: latestPruneCmd.status === 'executed' ? targetNodes.length : 0,
        };
    } else {
        sanitized.pruningSuggestions = null;
    }
    return sanitized;
};

/**
 * Obtiene la lista de forks de un RAG específico.
 * @param {string} ragId
 * @returns {Promise<object[]>}
 */
const getForks = async (ragId) => {
    const { data: forks, error } = await supabase
        .from('rag_nodes')
        .select('id, creator_id, title, short_description, category, status, stars, forks, updated_at, creator:users!creator_id (id, username, avatar_seed, avatar_style, avatar_url)')
        .eq('parent_rag_id', ragId)
        .order('created_at', { ascending: false });

    if (error) throw error;

    const forksMap = await buildForksMap(forks.map(r => r.id));
    return forks.map(rag => ({ ...rag, forks: forksMap[rag.id] || 0 }));
};

/**
 * Elimina un RAG si el usuario es el creador.
 * @param {string} ragId
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
const deleteRag = async (ragId, userId) => {
    await verifyOwnership(ragId, userId);

    // Manual cascade: delete evaluation results and models (no FK in DB)
    await evaluationRepository.deleteResultsForResource(ragId, 'rag');
    await evaluationRepository.deleteModelsForResource(ragId, 'rag');

    try {
        const dbConfig = await getRagNeo4jConfig(ragId);
        const VectorStoreFactory = require('./VectorStoreFactory');
        const store = VectorStoreFactory.getVectorStore(dbConfig.dbEngine);
        const credentials = dbConfig.dbEngine === 'Pinecone' ? dbConfig.pineconeCreds : dbConfig.neo4jConfig;

        await store.deleteRagData(credentials, ragId);

        if (dbConfig.dbEngine === 'Neo4j') {
            const Neo4jHelper = require('./Neo4jHelper');
            await Neo4jHelper.cleanOrphans(credentials, ragId);
        }
    } catch (dbErr) {
        console.warn(`[RagCrudService] Advertencia al eliminar datos externos del RAG ${ragId}:`, dbErr.message);
    }

    const { error: deleteError } = await supabase.from('rag_nodes').delete().eq('id', ragId);
    if (deleteError) throw deleteError;
    invalidateInferenceContext(ragId);
    await catalogReadCacheProxy.invalidateCatalog();
    return true;
};

/**
 * Actualiza el estado de un RAG (online/offline/degraded).
 */
const updateStatus = async (ragId, userId, status) => {
    await verifyOwnership(ragId, userId);
    const { error } = await supabase.from('rag_nodes').update({ status }).eq('id', ragId);
    if (error) throw error;
    invalidateInferenceContext(ragId);
    await catalogReadCacheProxy.invalidateCatalog();
    return true;
};

/**
 * Actualiza el parámetro top_k de un RAG.
 */
const updateTopK = async (ragId, userId, topK) => {
    await verifyOwnership(ragId, userId);
    const { error } = await supabase.from('rag_nodes').update({ top_k: topK }).eq('id', ragId);
    if (error) throw error;
    invalidateInferenceContext(ragId);
    await catalogReadCacheProxy.invalidateCatalog();
    return true;
};

/**
 * Actualiza la descripción larga de un RAG.
 */
const updateAbout = async (ragId, userId, longDescription) => {
    await verifyOwnership(ragId, userId);
    const { error } = await supabase.from('rag_nodes').update({ long_description: longDescription }).eq('id', ragId);
    if (error) throw error;
    invalidateInferenceContext(ragId);
    await catalogReadCacheProxy.invalidateCatalog();
    return true;
};

/**
 * Actualiza la descripción estructurada de un RAG.
 */
const updateStructuredDescription = async (ragId, userId, structuredData) => {
    await verifyOwnership(ragId, userId);
    const { error } = await supabase.from('rag_nodes').update({ structured_description: structuredData }).eq('id', ragId);
    if (error) throw error;
    invalidateInferenceContext(ragId);
    await catalogReadCacheProxy.invalidateCatalog();
    return true;
};

/**
 * Actualiza la visibilidad de un RAG (public/private).
 */
const updateVisibility = async (ragId, userId, visibility) => {
    await verifyOwnership(ragId, userId);

    if (!['public', 'private'].includes(visibility)) {
        const error = new Error('Visibilidad inválida. Debe ser public o private.');
        error.statusCode = 400;
        throw error;
    }

    const { error } = await supabase.from('rag_nodes').update({ visibility }).eq('id', ragId);
    if (error) throw error;
    invalidateInferenceContext(ragId);
    await catalogReadCacheProxy.invalidateCatalog();
    return true;
};

/**
 * Actualiza los test cases del benchmark de un RAG (invalida evaluaciones previas).
 */
const updateBenchmarks = async (ragId, userId, testCasesRaw) => {
    await verifyOwnership(ragId, userId);

    const { data: activeCampaigns, error: campaignError } = await supabase
        .from('campaigns')
        .select('id, status')
        .eq('rag_id', ragId)
        .in('status', ['active', 'scheduled'])
        .limit(1);

    if (campaignError) throw campaignError;

    if (activeCampaigns && activeCampaigns.length > 0) {
        const error = new Error(
            'No se pueden modificar las preguntas del benchmark mientras haya una campaña de recompensas activa o programada. ' +
            'Finaliza o cancela la campaña primero.'
        );
        error.statusCode = 400;
        throw error;
    }

    await BenchmarkRepository.saveOwnBenchmarksOnly(ragId, testCasesRaw);

    const { error: deleteResultsError } = await supabase.from('rag_evaluation_results').delete().eq('resource_id', ragId).eq('resource_type', 'rag');
    if (deleteResultsError) throw deleteResultsError;

    const { data: currentConfig } = await supabase.from('rag_configs').select('advanced').eq('rag_id', ragId).maybeSingle();
    if (currentConfig) {
        const advanced = currentConfig.advanced || {};
        advanced.ragasMetrics = null;
        await supabase.from('rag_configs').update({ advanced }).eq('rag_id', ragId);
    }

    await supabase.from('rag_nodes').update({ accuracy: null, recall: null }).eq('id', ragId);
    invalidateInferenceContext(ragId);
    await catalogReadCacheProxy.invalidateCatalog();

    return { message: 'Benchmark actualizado exitosamente. Las evaluaciones previas han sido invalidadas.' };
};

/**
 * Recupera y desencripta la configuración de Neo4j o Pinecone para un RAG Node.
 * Criterio canónico de engine: presencia de credenciales en rag_configs
 * (pinecone_api_key_enc → Pinecone; si no, neo4j_uri → Neo4j). NO usa
 * rag_nodes.db_engine (puede estar desincronizado). Usa RAG_CONFIG_CREDENTIALS
 * (proyección segura, sin SELECT *) + decrypt (plan §3.7.2).
 * @param {string} ragId
 * @returns {Promise<object>}
 */
const getRagNeo4jConfig = async (ragId) => {
    const { RagExecutionContext } = require('./rag/RagExecutionContext');
    const { buildCredentials } = require('./ragCredentials');
    const ctx = await RagExecutionContext.load(ragId, { resolveStoreCredentials: false });
    if (!ctx) {
        throw new Error(`Configuración para el RAG ${ragId} no encontrada.`);
    }

    // Prioridad canónica por credenciales (pinecone_api_key_enc → Pinecone; si no, Neo4j vía Neo4jTenantRouter)
    if (ctx.config?.pinecone_api_key_enc || ctx.dbEngine === 'Pinecone') {
        return {
            dbEngine: 'Pinecone',
            pineconeCreds: buildCredentials('Pinecone', ctx.config, ctx.rag),
        };
    }

    return {
        dbEngine: 'Neo4j',
        neo4jConfig: buildCredentials('Neo4j', ctx.config, ctx.rag),
    };
};

/**
 * Obtiene el top de competiciones ordenadas por reward pool.
 */
const getTopCompetitions = async (limit = 4) => {
    const { data, error } = await supabase.rpc('get_top_competitions', { p_limit: limit });
    if (error) throw error;

    const enriched = await enrichWithCreatorAvatars(data || []);
    const ragIds = (enriched || []).map(r => r.id);
    const [forksMap, activeCampaignsRes] = await Promise.all([
        buildForksMap(ragIds),
        ragIds.length
            ? supabase.from('campaigns').select('id, rag_id, start_date, end_date, prize_pool, locked_pool, status').in('rag_id', ragIds).order('created_at', { ascending: false })
            : Promise.resolve({ data: [] })
    ]);

    const campaignMap = pickCampaignMap(activeCampaignsRes?.data);

    return (enriched || []).map(rag => {
        const sanitized = sanitizeRagNode(rag);
        sanitized.tools = (sanitized.tools || []).filter(t => t.status === 'PROMOTED');
        sanitized.forks = forksMap[rag.id] || 0;
        sanitized.activeCampaign = campaignMap[rag.id] || null;
        sanitized.campaign_end_date = campaignMap[rag.id]?.end_date || null;
        return sanitized;
    });
};

/**
 * Obtiene el top de nodos trending ordenados por estrellas.
 */
const getTopTrending = async (limit = 4) => {
    const { data, error } = await supabase.rpc('get_top_trending', { p_limit: limit });
    if (error) throw error;

    const enriched = await enrichWithCreatorAvatars(data || []);
    const forksMap = await buildForksMap((enriched || []).map(r => r.id));

    return (enriched || []).map(rag => {
        const sanitized = sanitizeRagNode(rag);
        sanitized.tools = (sanitized.tools || []).filter(t => t.status === 'PROMOTED');
        sanitized.forks = forksMap[rag.id] || 0;
        return sanitized;
    });
};

/**
 * Adjunta una herramienta MCP comunitaria a un RAG Node.
 */
const addCommunityMcpTool = async (ragId, mcpNodeId, userId) => {
    await verifyOwnership(ragId, userId);

    const { data: mcpNode, error: mcpErr } = await supabase
        .from('mcp_nodes')
        .select('id, visibility, creator_id')
        .eq('id', mcpNodeId)
        .single();

    if (mcpErr || !mcpNode) {
        const error = new Error('Herramienta MCP no encontrada.');
        error.statusCode = 404;
        throw error;
    }

    if (mcpNode.visibility !== 'public' && mcpNode.creator_id !== userId) {
        const error = new Error('No tienes permisos para adjuntar esta herramienta MCP.');
        error.statusCode = 403;
        throw error;
    }

    const { error: insertErr } = await supabase
        .from('rag_mcp_tools')
        .upsert({ rag_id: ragId, mcp_node_id: mcpNodeId, is_active: true }, { onConflict: 'rag_id,mcp_node_id' });

    if (insertErr) throw insertErr;
    return true;
};

/**
 * Remueve una herramienta MCP comunitaria de un RAG Node.
 */
const removeCommunityMcpTool = async (ragId, mcpNodeId, userId) => {
    await verifyOwnership(ragId, userId);

    const { error: delErr } = await supabase
        .from('rag_mcp_tools')
        .delete()
        .eq('rag_id', ragId)
        .eq('mcp_node_id', mcpNodeId);

    if (delErr) throw delErr;
    return true;
};

module.exports = {
    createRagAggregate,
    getPublicRags,
    applyOwnerDashboardOverlay,
    getRagById,
    getForks,
    deleteRag,
    updateStatus,
    updateTopK,
    updateAbout,
    updateStructuredDescription,
    updateVisibility,
    updateBenchmarks,
    getTopCompetitions,
    getTopTrending,
    getRagNeo4jConfig,
    addCommunityMcpTool,
    removeCommunityMcpTool,
};
