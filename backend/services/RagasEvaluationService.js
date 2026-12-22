/**
 * @file RagasEvaluationService.js
 * @description Servicio de evaluación RAGAS. Orquesta:
 *   1. Carga del benchmark (JSON local o desde Supabase).
 *   2. Bucle de inferencia y recuperación desde Neo4j.
 *   3. Cálculo de métricas RAGAS vía LLM Evaluador (DeepSeek).
 *   4. Cálculo del Semantic Lift (ΔQ) contra evaluación previa.
 *   5. Persistencia en Supabase + señal para poda.
 *
 * Referencia: docs/REPORT-Evaluation-Strategy.md §3
 */

'use strict';

const supabase = require('../lib/supabase');
const { decrypt } = require('../lib/crypto');
const modelCrypto = require('../lib/modelCrypto');
const { RAG_CONFIG_CREDENTIALS } = require('../lib/queryHelpers');
const { getVectorStore } = require('./VectorStoreFactory');
const { RagExecutionContext } = require('./rag/RagExecutionContext');
const LLMHelper = require('./LLMHelper');
const registry = require('../config/modelRegistry');
const { limitConcurrency } = require('../utils/concurrency');
const evaluationRepository = require('../repositories/EvaluationRepository');
const { DEFAULT_INFERENCE_INSTRUCTIONS } = require('../lib/constants');
const { FAITHFULNESS_PROMPT, ANSWER_RELEVANCE_PROMPT, CONTEXT_PRECISION_PROMPT, CONTEXT_RECALL_PROMPT } = require('../lib/ragasPrompts');
const { extractScore } = require('../utils/llmParser');
const {
    FaithfulnessMetricStrategy,
    AnswerRelevancyMetricStrategy,
    ContextPrecisionMetricStrategy,
    ContextRecallMetricStrategy,
} = require('./ragas/StandardRagasEvaluator');

// ── Servicio Principal ───────────────────────────────────────────────────────

class RagasEvaluationService {



    /**
     * Evalúa una métrica específica usando el LLM evaluador.
     *
     * @param {string} prompt     Plantilla del prompt
     * @param {object} vars       { question, generatedAnswer, contexts, groundTruth }
     * @param {object} [opts]     { judgeProvider, judgeKey } — modelo juez configurado
     * @returns {Promise<number>} Score 0.0-1.0
     */
    static async evaluateMetric(prompt, vars, opts = {}) {
        const contextText = Array.isArray(vars.contexts)
            ? vars.contexts.join('\n---\n')
            : vars.contexts || '';

        // Reemplazar variables en el prompt
        let filled = prompt
            .replace(/\{\{GROUND_TRUTH\}\}/g, vars.groundTruth || '')
            .replace(/\{\{QUESTION\}\}/g, vars.question || '');

        // Armar mensaje para el evaluador
        const userMessage = [
            vars.question ? `Pregunta: ${vars.question}\n` : '',
            contextText ? `Contexto:\n${contextText}\n` : '',
            vars.generatedAnswer ? `Respuesta Generada:\n${vars.generatedAnswer}\n` : '',
            vars.groundTruth ? `\nVerdad de Referencia: ${vars.groundTruth}` : ''
        ].filter(Boolean).join('\n');

        const result = await LLMHelper.deepseekChat(
            filled,
            userMessage,
            { temperature: opts.judgeTemperature ?? 0.1, maxTokens: 400, provider: opts.judgeProvider, apiKey: opts.judgeKey }
        );

        return extractScore(result);
    }

    /**
     * Maps a provider string to the LLM provider and default model.
     */
    static providerDefaults(provider) {
        const config = registry.REGISTRY[provider];
        if (!config) {
            const valid = Object.keys(registry.REGISTRY).join(', ');
            throw new Error(`Provider desconocido: "${provider}". Proveedores válidos: ${valid}.`);
        }
        return {
            provider: config.internalProvider,
            model: config.defaultModel,
            envKey: config.envKey,
        };
    }

    /**
     * Prepara los parámetros de evaluación para uno o todos los modelos.
     * Encapsula toda la lógica de queries Supabase, desencriptación,
     * mapeo de providers y construcción de neo4jConfig que estaba en el controller.
     *
     * @param {string} ragId
     * @param {string|null} evaluationModelId
     * @returns {Promise<{ jobs: Array<{neo4jConfig: object, opts: object, evaluationModelId?: string}> }>}
     */
    static async prepareEvaluation(ragId, evaluationModelId) {
        const ctx = await RagExecutionContext.load(ragId);
        if (!ctx) {
            throw new Error(`Configuración de RAG no encontrada: ${ragId}`);
        }

        const { rag: node, config, storeCredentials: neo4jConfig } = ctx;
        const advanced = config.advanced || {};

        // 2. Validar existencia y descifrabilidad del modelo juez (sin serializar la key en job_queue — R4)
        const judgeModel = advanced.judgeModel;
        if (!judgeModel || !judgeModel.provider || !judgeModel.api_key_enc) {
            throw new Error('No se ha configurado un modelo juez (judgeModel). Configúralo en "Zona de Peligro > Configuración de Modelos > Juez (RAGAS)".');
        }
        registry.getInternalProvider(judgeModel.provider);
        try {
            decrypt(judgeModel.api_key_enc);
        } catch {
            throw new Error('No se pudo desencriptar la API key del modelo juez. Reconfigura el juez en "Zona de Peligro > Configuración de Modelos".');
        }

        // 3. Preparar jobs con payload Zero-Secrets (R4): solo IDs y parámetros no sensibles.
        //    Las API keys (inferenceKey, judgeKey, embeddingKey) se resuelven en runtime dentro de evaluateNode().
        const jobs = [];

        if (evaluationModelId) {
            const evalModel = await evaluationRepository.findModelById(evaluationModelId, ctx.ragId, 'rag');
            if (!evalModel) {
                throw Object.assign(new Error('Modelo de evaluación no encontrado.'), { statusCode: 404 });
            }
            // Validar descifrabilidad antes de encolar
            decrypt(evalModel.api_key_enc);

            jobs.push({
                neo4jConfig,
                evaluationModelId: evalModel.id,
                opts: {
                    evaluationModelId: evalModel.id,
                    topK: node?.top_k || 5,
                    judgeTemperature: advanced.judgeModel?.temperature ?? 0.1,
                    inferenceTemperature: advanced.inferenceModel?.temperature ?? 0.3,
                }
            });
        } else {
            const allModels = await evaluationRepository.findModelsByRag(ctx.ragId, 'rag');

            if (allModels && allModels.length > 0) {
                for (const model of allModels) {
                    // Validar descifrabilidad antes de encolar
                    decrypt(model.api_key_enc);

                    jobs.push({
                        neo4jConfig,
                        evaluationModelId: model.id,
                        opts: {
                            evaluationModelId: model.id,
                            topK: node?.top_k || 5,
                            judgeTemperature: advanced.judgeModel?.temperature ?? 0.1,
                            inferenceTemperature: advanced.inferenceModel?.temperature ?? 0.3,
                        }
                    });
                }
            } else {
                throw new Error('No hay modelos de evaluación configurados. Agrega al menos uno en "Zona de Peligro > Modelos de Evaluación".');
            }
        }

        return { jobs };
    }

    /**
     * Provider-agnostic evaluation loop. Looks up db_engine from rag_nodes,
     * builds credentials, and uses the vector store factory for retrieval.
     *
    /**
     * Provider-agnostic evaluation loop. Looks up db_engine from rag_nodes,
     * builds credentials, and uses the vector store factory for retrieval.
     *
     * @param {string} ragId
     * @param {object} [neo4jConfig]   Legacy Neo4j config (fallback if no db_engine set)
     * @param {object} [opts]
     * @param {string} [opts.inferenceModel]  Modelo para generar respuestas
     * @param {string} [opts.inferenceKey]    API key para inferencia
     * @param {string} [opts.provider]        Provider: deepseek, openai, claude, gemini
     * @param {number} [opts.topK=5]         Número de nodos a recuperar
     * @param {Benchmark} [benchmark]         Objeto Benchmark de dominio (opcional)
     * @returns {Promise<object>} { metrics, details, usageTracker, deltaQ, previousMetrics }
     */
    static async evaluateNode(ragId, neo4jConfig, opts = {}, benchmark = null) {
        // 0. Cargar contexto unificado (rag + config + credenciales multi-tenant + embeddings)
        const ctx = await RagExecutionContext.load(ragId, {
            resolveStoreCredentials: !(neo4jConfig && neo4jConfig.uri),
        });
        if (!ctx) {
            throw new Error(`Configuración de RAG no encontrada: ${ragId}`);
        }

        const { rag: node, config: configFull, dbEngine, embedding: embSpec } = ctx;
        const resolvedRagId = ctx.ragId;
        const topK = opts.topK || node?.top_k || 5;
        const store = getVectorStore(dbEngine);

        // Credenciales del vector store: preservar neo4jConfig explícito si fue inyectado (tests/legacy)
        const credentials = (dbEngine !== 'Pinecone' && neo4jConfig && neo4jConfig.uri)
            ? { ...neo4jConfig }
            : ctx.storeCredentials;

        // 0b. Compatibilidad dual (R4 Zero-Secrets):
        //     Usar inferenceKey/inferenceModel/provider si vienen inyectados; si no, resolverlos en runtime.
        let inferenceModel = opts.inferenceModel || null;
        let inferenceKey = opts.inferenceKey || null;
        let provider = opts.provider || null;
        let evaluationModelId = opts.evaluationModelId || null;

        if (!inferenceModel || !inferenceKey || !provider) {
            if (!evaluationModelId) {
                evaluationModelId = configFull?.reference_model_id || null;
            }
            if (!evaluationModelId) {
                const models = await evaluationRepository.findModelsByRag(resolvedRagId, 'rag');
                evaluationModelId = models?.[0]?.id || null;
            }
            if (evaluationModelId) {
                const evalModel = await evaluationRepository.findModelById(evaluationModelId, resolvedRagId, 'rag');
                if (evalModel) {
                    inferenceModel = inferenceModel || evalModel.model_name;
                    inferenceKey = inferenceKey || modelCrypto.decryptModelApiKey(evalModel)?.apiKey || (evalModel.api_key_enc ? decrypt(evalModel.api_key_enc) : null);
                    provider = provider || registry.getInternalProvider(evalModel.provider);
                }
            }
        }

        if (!inferenceModel) throw new Error('opts.inferenceModel es requerido.');
        if (!inferenceKey) throw new Error('opts.inferenceKey es requerido.');
        if (!provider) throw new Error('opts.provider es requerido.');

        // 0c. Compatibilidad dual para modelo juez (judgeProvider + judgeKey)
        const advanced = configFull?.advanced || {};
        let judgeProvider = opts.judgeProvider || null;
        let judgeKey = opts.judgeKey || null;
        if (!judgeProvider || !judgeKey) {
            const jm = advanced.judgeModel;
            if (jm && jm.provider && jm.api_key_enc) {
                judgeProvider = judgeProvider || registry.getInternalProvider(jm.provider);
                judgeKey = judgeKey || decrypt(jm.api_key_enc);
            }
        }
        const judgeTemperature = opts.judgeTemperature ?? advanced.judgeModel?.temperature ?? 0.1;
        const inferenceTemperature = opts.inferenceTemperature ?? advanced.inferenceModel?.temperature ?? 0.3;

        const embeddingOpts = {
            provider: embSpec.provider,
            model: embSpec.model,
            apiKey: embSpec.apiKey,
        };

        // 1. Cargar/Inyectar benchmark de dominio
        let domainBenchmark = benchmark;
        if (!domainBenchmark) {
            const BenchmarkRepository = require('./../repositories/BenchmarkRepository');
            domainBenchmark = await BenchmarkRepository.getBenchmarkByRagId(ragId);
        }

        if (!domainBenchmark || !domainBenchmark.testCases || domainBenchmark.testCases.length === 0) {
            throw new Error(`Benchmark no encontrado o sin casos de prueba para RAG ${ragId}.`);
        }

        const testCases = domainBenchmark.testCases;

        console.log(`[RAGAS] Evaluando RAG ${ragId} (${dbEngine}) con ${testCases.length} casos de prueba (concurrencia)...`);

        // Cargar skills del RAG para inyectarlos en la evaluación (alineación con inferencia de producción)
        const { data: ragSkills, error: skillsErr } = await supabase
            .from('skills')
            .select('name, description, content')
            .eq('rag_id', ragId);

        if (skillsErr) console.warn(`[RAGAS] Error al cargar skills para ${ragId}: ${skillsErr.message}`);

        const hasSkills = ragSkills && ragSkills.length > 0;
        const skillsContext = hasSkills
            ? ragSkills.map(s =>
                `=== ${s.name} ===\n${s.description ? s.description + '\n' : ''}${s.content}`
            ).join('\n\n')
            : '';

        // 2. Recuperar evaluación previa para calcular ΔQ
        const previousMetrics = await this.getPreviousMetrics(ragId);

        // 3. Inicializar acumuladores y detalles
        const usageTracker = {}; // { chunkId: hitCount } (solo relevante para Neo4j/pruning)
        const details = [];

        // Límite de concurrencia configurable vía env
        const concurrencyLimit = parseInt(process.env.RAGAS_CONCURRENCY_LIMIT, 10) || 3;

        // 4. Mapear test cases a tareas ejecutables
        const tasks = testCases.map((tc, idx) => async () => {
            console.log(`[RAGAS] Iniciando caso ${idx + 1}/${testCases.length}: "${tc.question.slice(0, 60)}..."`);

            // 4a. Generar embedding para la pregunta (contrato único EmbeddingConfigResolver)
            const questionEmbedding = await LLMHelper.getEmbedding(tc.question, { ...embeddingOpts, role: 'query', priority: 'cron' });

            // Asegurar conexión activa
            try {
                await store.verifyConnection(credentials);
            } catch {
                // Si falla, continuar e intentar la consulta de todas formas
            }

            // 4b. Recuperar contexto desde el vector store
            const { contexts, nodeIds } = await store.retrieveContext(
                credentials, questionEmbedding, ragId, topK, tc.question
            );

            // 4c. Generar respuesta usando DeepSeek con contexto
            const contextPrompt = contexts.length > 0
                ? `Contexto del grafo de conocimiento:\n${contexts.join('\n---\n')}\n\nPregunta: ${tc.question}\n\nResponde basándose en el contexto proporcionado.`
                : `Pregunta: ${tc.question}\n\n(No se encontró contexto relevante en el grafo)`;

            const systemPrompt = `Eres un asistente de RAG que responde preguntas basándose exclusivamente en el contexto del grafo proporcionado.\n\n` +
                `${hasSkills ? `Conocimientos/habilidades especializados (Skills del RAG):\n${skillsContext}\n\nUsa estos conocimientos/reglas cuando la pregunta o la respuesta estén relacionadas con alguno de ellos.\n\n` : ''}` +
                DEFAULT_INFERENCE_INSTRUCTIONS;

            const generatedAnswer = await LLMHelper.deepseekChat(
                systemPrompt,
                contextPrompt,
                { temperature: inferenceTemperature, maxTokens: 1024, provider, model: inferenceModel, apiKey: inferenceKey }
            );

            // 4d. Evaluar métricas RAGAS
            const evalVars = {
                question: tc.question,
                generatedAnswer,
                contexts,
                groundTruth: tc.groundTruth
            };

            if (!judgeProvider || !judgeKey) {
                throw new Error('judgeProvider y judgeKey son requeridos para evaluar métricas RAGAS.');
            }
            const judgeOpts = {
                judgeProvider,
                judgeKey,
                judgeTemperature,
                evaluateMetric: (p, v, o) => this.evaluateMetric(p, v, o),
            };

            const strategies = Array.isArray(opts.metricStrategies) && opts.metricStrategies.length > 0
                ? opts.metricStrategies
                : [
                    new FaithfulnessMetricStrategy(),
                    new AnswerRelevancyMetricStrategy(),
                    new ContextPrecisionMetricStrategy(),
                    new ContextRecallMetricStrategy(),
                ];

            const scoreEntries = await Promise.all(
                strategies.map(async (strategy) => [
                    strategy.metricKey,
                    await strategy.computeScore(evalVars, judgeOpts),
                ])
            );
            const scoreMap = Object.fromEntries(scoreEntries);
            const faithfulness = scoreMap.faithfulness ?? 0;
            const answerRelevance = scoreMap.answerRelevance ?? 0;
            const contextPrecision = scoreMap.contextPrecision ?? 0;
            const contextRecall = scoreMap.contextRecall ?? 0;

            console.log(`  → Caso ${idx + 1} completado. F:${faithfulness.toFixed(3)} AR:${answerRelevance.toFixed(3)} CP:${contextPrecision.toFixed(3)} CR:${contextRecall.toFixed(3)}`);

            return {
                testCaseId: tc.id || null,
                question: tc.question,
                groundTruth: tc.groundTruth,
                generatedAnswer,
                contexts,
                faithfulness,
                answerRelevance,
                contextPrecision,
                contextRecall,
                contextsFound: contexts.length,
                nodesRetrieved: nodeIds,
                sourceRagName: tc.sourceRagName || null
            };
        });

        // Ejecutar con concurrencia controlada
        const caseResults = await limitConcurrency(tasks, concurrencyLimit);

        // 5. Calcular sumatorias y promedios
        let totalF = 0, totalAR = 0, totalCP = 0, totalCR = 0;
        
        caseResults.forEach(res => {
            totalF += res.faithfulness;
            totalAR += res.answerRelevance;
            totalCP += res.contextPrecision;
            totalCR += res.contextRecall;
            
            // Acumular usageTracker
            if (res.nodesRetrieved && Array.isArray(res.nodesRetrieved)) {
                res.nodesRetrieved.forEach(id => {
                    usageTracker[id] = (usageTracker[id] || 0) + 1;
                });
            }

            details.push(res);
        });

        const n = testCases.length;
        const metrics = {
            faithfulness: Math.round((totalF / n) * 1000) / 1000,
            answerRelevance: Math.round((totalAR / n) * 1000) / 1000,
            contextPrecision: Math.round((totalCP / n) * 1000) / 1000,
            contextRecall: Math.round((totalCR / n) * 1000) / 1000
        };

        // 6. Calcular Semantic Lift (ΔQ)
        let deltaQ = null;
        if (previousMetrics) {
            const deltaF = metrics.faithfulness - (previousMetrics.faithfulness || 0);
            const deltaAR = metrics.answerRelevance - (previousMetrics.answerRelevance || 0);
            const deltaCP = metrics.contextPrecision - (previousMetrics.contextPrecision || 0);
            const deltaCR = metrics.contextRecall - (previousMetrics.contextRecall || 0);
            deltaQ = Math.round((deltaF + deltaAR + deltaCP + deltaCR) * 1000) / 1000;
        }

        console.log(`[RAGAS] Resultados promedio: F=${metrics.faithfulness} AR=${metrics.answerRelevance} CP=${metrics.contextPrecision} CR=${metrics.contextRecall} ΔQ=${deltaQ ?? 'N/A'}`);

        return {
            metrics,
            details,
            usageTracker,
            deltaQ,
            previousMetrics,
            benchmarkId: domainBenchmark.id || null,
            totalTestCases: n,
            evaluatedAt: new Date().toISOString()
        };
    }

    /**
     * Persiste los resultados de la evaluación en Supabase.
     *
     * @param {string} ragId
     * @param {object} evalResult  Resultado de evaluateNode
     */
    static async persistMetrics(ragId, evalResult) {
        const { metrics, deltaQ, evaluatedAt } = evalResult;

        // 1. Actualizar rag_configs.advanced.ragasMetrics
        const { data: existing } = await supabase
            .from('rag_configs')
            .select('advanced')
            .eq('rag_id', ragId)
            .single();

        const advanced = existing?.advanced || {};
        // R5: si existían flags booleanos legacy en advanced.ragasMetrics, migrarlos a advanced.ragasEnabledMetrics
        const prevRagas = advanced.ragasMetrics;
        if (
            prevRagas &&
            !advanced.ragasEnabledMetrics &&
            typeof prevRagas.faithfulness === 'boolean'
        ) {
            advanced.ragasEnabledMetrics = {
                faithfulness: Boolean(prevRagas.faithfulness),
                answerRelevance: Boolean(prevRagas.answerRelevance),
                contextPrecision: Boolean(prevRagas.contextPrecision),
                contextRecall: Boolean(prevRagas.contextRecall),
            };
        }
        advanced.ragasMetrics = {
            faithfulness: metrics.faithfulness,
            answerRelevance: metrics.answerRelevance,
            contextPrecision: metrics.contextPrecision,
            contextRecall: metrics.contextRecall,
            deltaQ: deltaQ,
            evaluatedAt,
            totalTestCases: evalResult.totalTestCases,
            previousEvaluation: evalResult.previousMetrics
                ? {
                    faithfulness: evalResult.previousMetrics.faithfulness,
                    answerRelevance: evalResult.previousMetrics.answerRelevance,
                    contextPrecision: evalResult.previousMetrics.contextPrecision,
                    contextRecall: evalResult.previousMetrics.contextRecall
                }
                : null
        };

        const { error: configError } = await supabase
            .from('rag_configs')
            .update({ advanced })
            .eq('rag_id', ragId);

        if (configError) {
            throw new Error(`Error al persistir métricas en rag_configs: ${configError.message}`);
        }

        // 2. Actualizar accuracy + recall en rag_nodes (legacy, leídos por BenchmarkService)
        const { error: nodeError } = await supabase
            .from('rag_nodes')
            .update({
                accuracy: metrics.faithfulness,
                recall: metrics.contextRecall
            })
            .eq('id', ragId);

        if (nodeError) {
            console.warn(`[RAGAS] Warning al actualizar rag_nodes.metrics: ${nodeError.message}`);
        }

        console.log(`[RAGAS] Métricas persistidas en Supabase para RAG ${ragId}`);
    }

    /**
     * Obtiene métricas de evaluación previas.
     */
    static async getPreviousMetrics(ragId) {
        try {
            const { data: config } = await supabase
                .from('rag_configs')
                .select('advanced')
                .eq('rag_id', ragId)
                .single();

            const prev = config?.advanced?.ragasMetrics;
            const isNumericMetric = (v) => typeof v === 'number' && Number.isFinite(v);
            if (isNumericMetric(prev?.faithfulness)) {
                return {
                    faithfulness: prev.faithfulness,
                    answerRelevance: isNumericMetric(prev.answerRelevance) ? prev.answerRelevance : 0,
                    contextPrecision: isNumericMetric(prev.contextPrecision) ? prev.contextPrecision : 0,
                    contextRecall: isNumericMetric(prev.contextRecall) ? prev.contextRecall : 0
                };
            }
        } catch { /* no previous metrics */ }

        return null;
    }

    /**
     * Ejecuta evaluación completa + persistencia + poda.
     *
     * @param {string} ragId
     * @param {object} neo4jConfig
     * @param {object} [opts]
     * @param {string} [opts.evaluationModelId]  ID del rag_evaluation_models row (opcional)
     * @param {Benchmark} [benchmark]             Objeto Benchmark de dominio (opcional)
     * @returns {Promise<object>} { metrics, deltaQ, details, pruningResult }
     */
    static async evaluateAndPersist(ragId, neo4jConfig, opts = {}, benchmark = null) {
        // 1. Evaluar
        const evalResult = await this.evaluateNode(ragId, neo4jConfig, opts, benchmark);

        // 2. Persistir a rag_configs / rag_nodes (compatibilidad legacy)
        await this.persistMetrics(ragId, evalResult);

        // 3. Persistir resultados por modelo si evaluationModelId está presente
        //    y propagar evaluationResultId (Problema #4) para actualizar
        //    campaigns.final_evaluation_id desde el handler reevaluate-campaign.
        let evaluationResultId = null;
        if (opts.evaluationModelId) {
            evaluationResultId = await this.persistModelMetrics(ragId, opts.evaluationModelId, evalResult, opts);
        }

        return {
            metrics: evalResult.metrics,
            deltaQ: evalResult.deltaQ,
            details: evalResult.details,
            previousMetrics: evalResult.previousMetrics,
            usageTracker: evalResult.usageTracker,
            evaluatedAt: evalResult.evaluatedAt,
            evaluationResultId, // ← NUEVO: permite actualizar campaigns.final_evaluation_id
        };
    }

    /**
     * Obtiene métricas previas para un modelo de evaluación específico.
     * Delegado a EvaluationRepository (Repository Pattern).
     */
    static async getPreviousModelMetrics(ragId, evaluationModelId) {
        try {
            return await evaluationRepository.findPreviousMetrics(ragId, evaluationModelId, 'rag');
        } catch { /* no previous metrics */ }
        return null;
    }

    /**
     * Persiste los resultados de evaluación en rag_evaluation_results.
     *
     * @param {string} ragId
     * @param {string} evaluationModelId  UUID del modelo en rag_evaluation_models
     * @param {object} evalResult  Resultado de evaluateNode
     * @param {object} opts  Opciones usadas en evaluateNode (tiene provider/modelName)
     */
    static async persistModelMetrics(ragId, evaluationModelId, evalResult, opts = {}) {
        const { metrics, deltaQ, evaluatedAt } = evalResult;

        const previousMetrics = await this.getPreviousModelMetrics(ragId, evaluationModelId);

        // 1. Resolver metadatos de BD PRIMERO (inversión de orden — inconsistencia L597-608).
        //    getModelMeta retorna null si falla, permitiendo el fallback a opts.
        const modelMeta = await evaluationRepository.getModelMeta(evaluationModelId);
        let provider  = modelMeta?.provider   || opts.provider;
        let modelName = modelMeta?.model_name || opts.inferenceModel;

        // 2. Validar DESPUÉS del fallback
        if (!provider)  throw new Error('provider es requerido para persistir métricas.');
        if (!modelName) throw new Error('inferenceModel es requerido para persistir métricas.');

        // 3. Persistir y retornar el ID creado (Problema #4 + columnas aditivas CU05)
        const resultPayload = {
            resource_id: ragId,
            resource_type: 'rag',
            evaluation_model_id: evaluationModelId,
            provider,
            model_name: modelName,
            strategy_profile: opts.strategyProfile || 'standard_ragas_v1',
            faithfulness: metrics.faithfulness,
            answer_relevance: metrics.answerRelevance,
            context_precision: metrics.contextPrecision,
            context_recall: metrics.contextRecall,
            delta_q: deltaQ,
            total_test_cases: evalResult.totalTestCases,
            previous_faithfulness: previousMetrics?.faithfulness,
            previous_answer_relevance: previousMetrics?.answerRelevance,
            previous_context_precision: previousMetrics?.contextPrecision,
            previous_context_recall: previousMetrics?.contextRecall,
            details: evalResult.details,
            evaluated_at: evaluatedAt
        };
        if (opts.jobId) resultPayload.job_id = opts.jobId;
        if (opts.campaignId) resultPayload.campaign_id = opts.campaignId;

        const saved = await evaluationRepository.saveResult(resultPayload);

        console.log(`[RAGAS] Métricas por modelo persistidas: ${provider}/${modelName}`);
        return saved?.id ?? null; // propagado hacia evaluateAndPersist
    }
}

module.exports = RagasEvaluationService;
