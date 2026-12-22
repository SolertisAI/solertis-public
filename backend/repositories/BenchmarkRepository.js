/**
 * @file BenchmarkRepository.js
 * @description Repositorio polimórfico genérico para benchmarks.
 *
 * Soporta 'rag' y 'factory' (cuando se reactive). Todos los métodos son
 * estáticos para mantener compatibilidad con la arquitectura existente.
 * Conserva wrappers retrocompatibles para los consumidores legacy:
 * RagCrudService, JobQueueService, RagasEvaluationService.
 *
 * Referencia: docs/plan-community-benchmarks.md §3.3
 */

'use strict';

const supabase = require('../lib/supabase');
const { TestCase, Benchmark } = require('../domain/Benchmark');
const BenchmarkMapper = require('../domain/BenchmarkMapper');

const RESOURCE_CONFIG = {
    rag:     { configTable: 'rag_configs',     configColumn: 'rag_id',     nodeTable: 'rag_nodes' },
    factory: { configTable: 'factory_configs', configColumn: 'factory_id', nodeTable: 'factory_nodes' },
};

function resourceConfig(resourceType) {
    const cfg = RESOURCE_CONFIG[resourceType];
    if (!cfg) throw new Error(`resourceType no soportado: ${resourceType}`);
    return cfg;
}

class BenchmarkRepository {

    // ── Lectura ─────────────────────────────────────────────────────────────

    /**
     * Obtiene el benchmark fusionado (propios + comunitarios resueltos)
     * para un recurso ('rag' | 'factory').
     *
     * @param {string} resourceId
     * @param {string} [resourceType='rag']
     * @returns {Promise<Benchmark|null>}
     */
    static async getBenchmark(resourceId, resourceType = 'rag') {
        const { configTable, configColumn } = resourceConfig(resourceType);

        const { data: config, error } = await supabase
            .from(configTable)
            .select('benchmarks')
            .eq(configColumn, resourceId)
            .maybeSingle();

        if (error || !config?.benchmarks) return null;

        const parsed = typeof config.benchmarks === 'string'
            ? JSON.parse(config.benchmarks)
            : config.benchmarks;

        if (!parsed.test_cases || !Array.isArray(parsed.test_cases)) return null;

        // Mapear con BenchmarkMapper (preserva community)
        const ownBenchmark = BenchmarkMapper.toDomain(parsed);

        const communityRefs = parsed.community || [];
        if (communityRefs.length === 0) return ownBenchmark;

        return this._mergeCommunity(ownBenchmark, communityRefs, resourceId);
    }

    /**
     * Wrapper retrocompatible legacy.
     */
    static async getBenchmarkByRagId(ragId) {
        return this.getBenchmark(ragId, 'rag');
    }

    // ── Fusión Comunitaria ──────────────────────────────────────────────────

    static async _mergeCommunity(ownBenchmark, communityRefs, resourceId) {
        const sourceIds = [...new Set(communityRefs.map(r => r.sourceRagId))];

        const { data: publicNodes } = await supabase
            .from('rag_nodes')
            .select('id')
            .in('id', sourceIds)
            .eq('visibility', 'public');

        if (!publicNodes || publicNodes.length === 0) {
            console.warn(`[BenchmarkRepository] Ninguna fuente comunitaria sigue siendo pública para ${resourceId}`);
            return ownBenchmark;
        }

        const activeIds = new Set(publicNodes.map(n => n.id));

        const nameMap = {};
        communityRefs.forEach(r => {
            if (activeIds.has(r.sourceRagId)) nameMap[r.sourceRagId] = r.sourceRagName;
        });

        const { data: sources } = await supabase
            .from('rag_configs')
            .select('rag_id, benchmarks')
            .in('rag_id', [...activeIds]);

        const communityTestCases = [];
        const warnedSources = new Set();

        for (const src of sources || []) {
            const tcs = src.benchmarks?.test_cases || [];
            const ragName = nameMap[src.rag_id];
            if (!ragName) continue;

            tcs.forEach(tc => {
                if (!tc.question) {
                    if (!warnedSources.has(src.rag_id)) {
                        console.warn(`[BenchmarkRepository] Fuente ${src.rag_id} tiene test cases sin pregunta, saltando...`);
                        warnedSources.add(src.rag_id);
                    }
                    return;
                }
                communityTestCases.push(
                    new TestCase(
                        tc.id || `comm_${src.rag_id}_${communityTestCases.length}`,
                        tc.question,
                        tc.ground_truth || '',
                        ragName
                    )
                );
            });
        }

        const merged = new Benchmark(
            [...ownBenchmark.testCases, ...communityTestCases],
            communityRefs
        );

        console.log(`[BenchmarkRepository] Benchmark fusionado: ${ownBenchmark.testCases.length} propios + ${communityTestCases.length} comunitarios = ${merged.testCases.length} total`);
        return merged;
    }

    // ── Escritura ───────────────────────────────────────────────────────────

    /**
     * Guarda SOLO los test cases propios, preservando el array community (G1).
     */
    static async saveOwnBenchmarksOnly(resourceId, testCasesRaw, resourceType = 'rag') {
        const { configTable, configColumn } = resourceConfig(resourceType);

        const { data: config, error: readError } = await supabase
            .from(configTable)
            .select('benchmarks')
            .eq(configColumn, resourceId)
            .maybeSingle();

        if (readError) throw readError;

        const existing = config?.benchmarks || {};
        const communityRefs = existing.community || [];

        const ownCount = testCasesRaw.length;
        const communityCount = await this._countCommunityCases(communityRefs);

        if (ownCount === 0 && communityRefs.length === 0) {
            throw Object.assign(
                new Error('El benchmark debe contener al menos una pregunta propia o un benchmark comunitario importado.'),
                { statusCode: 400 }
            );
        }

        if (ownCount + communityCount > 40) {
            throw Object.assign(
                new Error(`La cantidad total de casos (${ownCount} propios + ${communityCount} comunitarios = ${ownCount + communityCount}) excede el límite de 40. Reduce la cantidad de preguntas propias o elimina referencias comunitarias.`),
                { statusCode: 400 }
            );
        }

        const payload = {
            test_cases: testCasesRaw.map(tc => ({
                id: tc.id,
                question: tc.question,
                ground_truth: tc.ground_truth,
            })),
            community: communityRefs,
        };

        await this._upsertBenchmark(configTable, configColumn, resourceId, payload);
        return { testCases: testCasesRaw, community: communityRefs };
    }

    // ── Referencias Comunitarias ────────────────────────────────────────────

    static async addCommunityReference(resourceId, ref, resourceType = 'rag') {
        const { configTable, configColumn } = resourceConfig(resourceType);

        const { data: config, error: readError } = await supabase
            .from(configTable)
            .select('benchmarks')
            .eq(configColumn, resourceId)
            .maybeSingle();

        if (readError) throw readError;

        const existing = config?.benchmarks || {};
        const communityRefs = existing.community || [];

        if (communityRefs.some(r => r.sourceRagId === ref.sourceRagId)) {
            throw Object.assign(
                new Error('Este benchmark comunitario ya está importado.'),
                { statusCode: 409 }
            );
        }

        communityRefs.push(ref);

        const payload = { test_cases: existing.test_cases || [], community: communityRefs };
        await this._upsertBenchmark(configTable, configColumn, resourceId, payload);
    }

    static async removeCommunityReference(resourceId, refId, resourceType = 'rag') {
        const { configTable, configColumn } = resourceConfig(resourceType);

        const { data: config, error: readError } = await supabase
            .from(configTable)
            .select('benchmarks')
            .eq(configColumn, resourceId)
            .maybeSingle();

        if (readError) throw readError;
        if (!config) return;

        const existing = config?.benchmarks || {};
        const communityRefs = (existing.community || []).filter(r => r.id !== refId);
        const payload = { test_cases: existing.test_cases || [], community: communityRefs };

        const { error: writeError } = await supabase
            .from(configTable)
            .update({ benchmarks: payload })
            .eq(configColumn, resourceId);

        if (writeError) throw writeError;
    }

    static async _upsertBenchmark(configTable, configColumn, resourceId, payload) {
        const { error } = await supabase
            .from(configTable)
            .upsert(
                { [configColumn]: resourceId, benchmarks: payload },
                { onConflict: configColumn }
            );
        if (error) throw error;
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    static async _countCommunityCases(communityRefs) {
        if (!communityRefs || communityRefs.length === 0) return 0;
        const sourceIds = [...new Set(communityRefs.map(r => r.sourceRagId))];
        const { data: sources } = await supabase
            .from('rag_configs')
            .select('benchmarks')
            .in('rag_id', sourceIds);

        let count = 0;
        for (const src of sources || []) {
            count += src.benchmarks?.test_cases?.length || 0;
        }
        return count;
    }

    static async searchCommunity(query, resourceType = 'rag', limit = 20, excludeResourceId = null) {
        const { data, error } = await supabase
            .rpc('search_community_benchmarks', {
                p_query: query,
                p_resource_type: resourceType,
                p_limit: limit,
                p_exclude_resource_id: excludeResourceId || null,
            });

        if (error) {
            console.error('[BenchmarkRepository] Error en RPC search_community_benchmarks:', error.message);
            throw error;
        }

        return data || [];
    }

    static async verifyOwnership(resourceId, userId, resourceType = 'rag') {
        const { nodeTable } = resourceConfig(resourceType);
        const { data: node, error } = await supabase
            .from(nodeTable)
            .select('creator_id')
            .eq('id', resourceId)
            .maybeSingle();

        if (error || !node) return false;
        return node.creator_id === userId;
    }
}

module.exports = BenchmarkRepository;
