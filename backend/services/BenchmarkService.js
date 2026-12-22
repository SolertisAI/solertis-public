'use strict';

const supabase = require('../lib/supabase');
const BenchmarkRepository = require('../repositories/BenchmarkRepository');

const MAX_COMMUNITY_REFS = 5;
const MAX_TOTAL_TEST_CASES = 40;

const RESOURCE_CONFIG = {
    rag:     { configTable: 'rag_configs',     configColumn: 'rag_id',     nodeTable: 'rag_nodes' },
    factory: { configTable: 'factory_configs', configColumn: 'factory_id', nodeTable: 'factory_nodes' },
};

class BenchmarkService {

    static async search(query, resourceType = 'rag', excludeResourceId = null) {
        if (!query || typeof query !== 'string' || query.trim().length < 2) {
            return [];
        }
        return BenchmarkRepository.searchCommunity(query.trim(), resourceType, 20, excludeResourceId);
    }

    static async importCommunity(resourceId, userId, sourceRagId, resourceType = 'rag') {
        if (resourceType === 'rag' && resourceId === sourceRagId) {
            const err = new Error('No puedes importar el benchmark de tu propio RAG como referencia comunitaria.');
            err.statusCode = 400;
            throw err;
        }

        const isOwner = await BenchmarkRepository.verifyOwnership(resourceId, userId, resourceType);
        if (!isOwner) {
            const err = new Error('No tienes permisos para modificar este recurso.');
            err.statusCode = 403;
            throw err;
        }

        const { data: sourceNode, error: sourceError } = await supabase
            .from('rag_nodes')
            .select('id, title')
            .eq('id', sourceRagId)
            .eq('visibility', 'public')
            .maybeSingle();

        if (sourceError || !sourceNode) {
            const err = new Error('El RAG origen no existe o no es público.');
            err.statusCode = 404;
            throw err;
        }

        const { data: sourceConfig } = await supabase
            .from('rag_configs')
            .select('benchmarks')
            .eq('rag_id', sourceRagId)
            .maybeSingle();

        const parsedBenchmarks = typeof sourceConfig?.benchmarks === 'string'
            ? JSON.parse(sourceConfig.benchmarks)
            : sourceConfig?.benchmarks;
        const sourceTestCases = parsedBenchmarks?.test_cases || [];
        if (sourceTestCases.length === 0) {
            const err = new Error('El RAG origen no tiene preguntas en su benchmark.');
            err.statusCode = 400;
            throw err;
        }

        const { configTable, configColumn } = RESOURCE_CONFIG[resourceType];
        const { data: ownConfig } = await supabase
            .from(configTable)
            .select('benchmarks')
            .eq(configColumn, resourceId)
            .maybeSingle();

        const existing = ownConfig?.benchmarks || {};
        const currentRefs = existing.community || [];
        const ownCount = existing.test_cases?.length || 0;

        if (currentRefs.length >= MAX_COMMUNITY_REFS) {
            const err = new Error(`Máximo de ${MAX_COMMUNITY_REFS} referencias comunitarias alcanzado.`);
            err.statusCode = 400;
            throw err;
        }

        if (currentRefs.some(r => r.sourceRagId === sourceRagId)) {
            const err = new Error('Este benchmark ya está importado.');
            err.statusCode = 409;
            throw err;
        }

        const existingCommunityCount = await BenchmarkRepository._countCommunityCases(currentRefs);
        const projectedTotal = ownCount + existingCommunityCount + sourceTestCases.length;
        if (projectedTotal > MAX_TOTAL_TEST_CASES) {
            const err = new Error(
                `Importar este benchmark excede el límite de ${MAX_TOTAL_TEST_CASES} casos totales ` +
                `(${ownCount} propios + ${existingCommunityCount} comunitarios actuales + ${sourceTestCases.length} a importar = ${projectedTotal}).`
            );
            err.statusCode = 400;
            throw err;
        }

        const ref = {
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
            sourceRagId: sourceNode.id,
            sourceRagName: sourceNode.title,
            importedAt: new Date().toISOString(),
        };

        await BenchmarkRepository.addCommunityReference(resourceId, ref, resourceType);

        await this._invalidateEvaluations(resourceId, resourceType);

        return { message: 'Benchmark comunitario importado exitosamente.', ref };
    }

    static async removeCommunity(resourceId, userId, refId, resourceType = 'rag') {
        const isOwner = await BenchmarkRepository.verifyOwnership(resourceId, userId, resourceType);
        if (!isOwner) {
            const err = new Error('No tienes permisos para modificar este recurso.');
            err.statusCode = 403;
            throw err;
        }

        await BenchmarkRepository.removeCommunityReference(resourceId, refId, resourceType);

        await this._invalidateEvaluations(resourceId, resourceType);

        return { message: 'Referencia comunitaria eliminada.' };
    }

    static async _invalidateEvaluations(resourceId, resourceType = 'rag') {
        const { error: deleteResults } = await supabase
            .from('rag_evaluation_results')
            .delete()
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType);

        if (deleteResults) {
            console.error(`[BenchmarkService] Error invalidando evaluaciones para ${resourceId}:`, deleteResults.message);
        }

        const { configTable, configColumn, nodeTable } = RESOURCE_CONFIG[resourceType];

        const { data: currentConfig } = await supabase
            .from(configTable)
            .select('advanced')
            .eq(configColumn, resourceId)
            .maybeSingle();

        if (currentConfig) {
            const advanced = currentConfig.advanced || {};
            advanced.ragasMetrics = null;
            const { error: updateMetrics } = await supabase
                .from(configTable)
                .update({ advanced })
                .eq(configColumn, resourceId);

            if (updateMetrics) {
                console.error(`[BenchmarkService] Error reseteando ragasMetrics para ${resourceId}:`, updateMetrics.message);
            }
        }

        if (resourceType === 'rag') {
            const { error: updateNode } = await supabase
                .from(nodeTable)
                .update({ accuracy: null, recall: null })
                .eq('id', resourceId);

            if (updateNode) {
                console.error(`[BenchmarkService] Error reseteando metrics de rag_nodes para ${resourceId}:`, updateNode.message);
            }
        }
    }
}

module.exports = BenchmarkService;
