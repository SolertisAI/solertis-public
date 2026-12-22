/**
 * @file ContributionService.js
 * @description Servicio para gestionar tareas de contribución (RLHF) y registrar respuestas.
 *   Ahora encola la ingesta a Neo4j vía JobQueueService en lugar de fire-and-forget,
 *   garantizando que nunca se pierdan datos si el servidor se reinicia.
 */

'use strict';

const supabase = require('../lib/supabase');
const { decrypt } = require('../lib/crypto');
const JobQueueService = require('./JobQueueService');
const { buildDefaultContributionFilterChain } = require('./contributions/ContributionFilterChain');
const { ContributionStateFactory } = require('./contributions/ContributionStates');
const { Contribution, RagConfig, User } = require('../domain/DomainEntities');
const { ragVisibilityAccessProxy } = require('../proxies/RagVisibilityAccessProxy');

class ContributionService {
    /**
     * Obtiene las tareas de contribución.
     * En el MVP, devolvemos las tareas de `contribution_tasks` y sus preguntas.
     * Si no hay para una categoría, devolvemos unas por defecto.
     * 
     * @param {string} ragId ID del RAG node.
     * @param {string|null} [requestingUserId=null]
     * @returns {Promise<Array>} Lista de tareas.
     */
    static async getTasks(ragId, requestingUserId = null) {
        // Protección anti-IDOR: solo nodos públicos o del propietario.
        await ragVisibilityAccessProxy.assertCanRead(ragId, requestingUserId, { action: 'list_tasks' });

        // 1. Obtener la categoría del RAG node para filtrar tareas relevantes.
        const { data: ragNode, error: ragError } = await supabase
            .from('rag_nodes')
            .select('id, category')
            .eq('id', ragId)
            .single();

        if (ragError) {
            console.warn(`No se pudo obtener el RAG ${ragId}: ${ragError.message}. Usando categoría 'general'.`);
        }

        const ragCategory = ragNode?.category || 'general';

        // 2. Buscar tareas específicas de este RAG.
        let { data: customTasks, error: customTaskError } = await supabase
            .from('contribution_tasks')
            .select(`
                id,
                category,
                title,
                description,
                contribution_questions (
                    id,
                    text,
                    placeholder
                )
            `)
            .eq('rag_id', ragId);

        let tasks = customTasks || [];

        // 3. Fallback: si no hay tareas específicas, usar las de la categoría o generales.
        if (tasks.length === 0) {
            let { data: categoryTasks, error: taskError } = await supabase
                .from('contribution_tasks')
                .select(`
                    id,
                    category,
                    title,
                    description,
                    contribution_questions (
                        id,
                        text,
                        placeholder
                    )
                `)
                .eq('category', ragCategory)
                .is('rag_id', null);

            tasks = categoryTasks || [];

            if (tasks.length === 0) {
                const { data: genericTasks, error: genericError } = await supabase
                    .from('contribution_tasks')
                    .select(`
                        id,
                        category,
                        title,
                        description,
                        contribution_questions (
                            id,
                            text,
                            placeholder
                        )
                    `)
                    .eq('category', 'general')
                    .is('rag_id', null);

                if (!genericError) {
                    tasks = genericTasks || [];
                }
            }
        }

        // 4. Formatear al estilo esperado por el frontend.
        const formattedTasks = (tasks || []).map(t => {
            return {
                id: t.id,
                title: t.title,
                description: t.description,
                category: t.category,
                questions: (t.contribution_questions || []).map(q => ({
                    id: q.id,
                    text: q.text,
                    placeholder: q.placeholder,
                }))
            };
        });

        return formattedTasks;
    }

    /**
     * Registra una nueva contribución (RLHF).
     * 
     * @param {string} ragId ID del RAG.
     * @param {Object} taskData Datos de la tarea completada.
     * @param {string} userId ID del usuario evaluador.
     */
    static async submitContribution(ragId, taskData, userId) {
        // Buscar campaña activa para este RAG
        const now = new Date().toISOString();
        const { data: activeCampaign } = await supabase
            .from('campaigns')
            .select('id')
            .eq('rag_id', ragId)
            .eq('status', 'active')
            .lte('start_date', now)
            .gte('end_date', now)
            .limit(1)
            .maybeSingle();

        const campaignId = activeCampaign?.id || null;

        // Patrón Chain of Responsibility (CU14): AntiGamingRateFilter -> ContentSanitizerFilter
        const filterChain = buildDefaultContributionFilterChain({ supabaseClient: supabase });
        const filterResult = await filterChain.filter({
            ragId,
            userId,
            campaignId,
            correction: taskData?.correction,
        });

        if (!filterResult.allowed) {
            throw Object.assign(
                new Error(filterResult.message || 'Límite de contribuciones en espera alcanzado.'),
                { statusCode: filterResult.status || 429 }
            );
        }

        const initialState = ContributionStateFactory.fromStatus('pending');

        const contribution = Contribution.new({
            rag_id: ragId,
            user_id: userId,
            task_id: taskData.taskId || null,
            correction: taskData.correction,
            status: initialState.getStateName(),
            campaign_id: campaignId,
            content_hash: filterResult.contentHash || null,
            created_at: new Date().toISOString()
        });

        // Asumimos que la tabla existe (se mencionó en Active Context)
        const { data, error } = await supabase
            .from('contributions')
            .insert([contribution.toJSON()])
            .select()
            .single();

        if (error) {
            console.error(`Error insertando en contributions: ${error.message}`);
            throw new Error(`Error insertando en contributions: ${error.message}`);
        }

        // Simular otorgar logro de primera contribución
        await User.awardBadge(userId, 'FIRST_CONTRIBUTION');

        // ─── Encolar ingesta a Neo4j (segura contra reinicios) ──────
        try {
            // Obtener config del RAG (Neo4j credentials)
            const ragConfig = await RagConfig.findByRagId(ragId, { supabase });

            if (ragConfig) {
                // Obtener nombre del contribuidor
                const contributorName = (await User.getUsername(userId, { supabase })) || userId;
                const content = filterResult.rawContent || '';

                if (content) {
                    // Transición explícita de estado: pending -> ingesting (CU14 State Pattern)
                    if (initialState.canTransitionTo('ingesting')) {
                        const ingestingState = ContributionStateFactory.fromStatus('ingesting');
                        const { error: stateErr } = await supabase
                            .from('contributions')
                            .update({ status: ingestingState.getStateName() })
                            .eq('id', data.id)
                            .eq('status', 'pending');
                        if (!stateErr) {
                            data.status = ingestingState.getStateName();
                        }
                    }

                    // Encolar en JobQueue — si el servidor se reinicia, el worker
                    // retomará el job desde la BD cuando vuelva a iniciar.
                    await JobQueueService.enqueue('ingest-contribution', {
                        ragId,
                        contributionId: data.id,
                        campaignId,
                        contributorId: userId,
                        contributorName,
                        content
                    });
                }
            }
        } catch (neo4jErr) {
            // No fallar la contribución si la ingesta falla
            console.warn(`[Contribution] No se pudo encolar ingesta de contribución: ${neo4jErr.message}`);
        }

        return data;
    }

    /**
     * Obtiene las contribuciones enviadas para un RAG (protegido anti-IDOR).
     */
    static async getContributions(ragId, requestingUserId = null) {
        await ragVisibilityAccessProxy.assertCanRead(ragId, requestingUserId, { action: 'list_contributions' });

        const { data, error } = await supabase
            .from('contributions')
            .select(`
                id,
                rag_id,
                user_id,
                task_id,
                correction,
                status,
                created_at,
                users (
                    username,
                    avatar_seed,
                    avatar_style,
                    avatar_url
                )
            `)
            .eq('rag_id', ragId)
            .order('created_at', { ascending: false });

        if (error) {
            console.error('Error al obtener contribuciones:', error.message);
            throw new Error('Error al obtener contribuciones');
        }

        return data || [];
    }

    /**
     * Actualiza las tareas/preguntas específicas de un RAG.
     */
    static async updateRagTasks(ragId, questions) {
        // Borramos las tareas existentes para este RAG
        await supabase
            .from('contribution_tasks')
            .delete()
            .eq('rag_id', ragId);
        
        if (!questions || questions.length === 0) {
            return true;
        }

        const crypto = require('crypto');
        const taskId = `task-${ragId.substring(0, 8)}-${crypto.randomUUID().substring(0, 8)}`;
        
        const { error: taskError } = await supabase
            .from('contribution_tasks')
            .insert({
                id: taskId,
                rag_id: ragId,
                category: 'custom',
                title: 'Evaluación Personalizada',
                description: 'Preguntas definidas por el creador del nodo RAG'
            });

        if (taskError) throw taskError;

        const questionsToInsert = questions.map((q, idx) => ({
            id: `q-${taskId}-${idx}`,
            task_id: taskId,
            text: q.text,
            placeholder: q.placeholder || 'Responde aquí...'
        }));

        const { error: qError } = await supabase
            .from('contribution_questions')
            .insert(questionsToInsert);

        if (qError) throw qError;

        return true;
    }
}

module.exports = ContributionService;
