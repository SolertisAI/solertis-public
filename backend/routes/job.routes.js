/**
 * @file job.routes.js
 * @description Rutas de polling para trabajos asíncronos (ingesta, evaluación).
 */

'use strict';

const { Router } = require('express');
const JobQueueService = require('../services/JobQueueService');
const authorize = require('../middleware/authorize');
const supabase = require('../lib/supabase');

const router = Router();

/**
 * GET /api/jobs/:jobId
 * Obtiene el estado de un trabajo asíncrono.
 * Usado por el frontend para polling durante ingesta/evaluación.
 *
 * T6: autenticación + ownership. Solo el creador del RAG asociado al job
 * (jobs con `rag_id`, p. ej. ingest-file / evaluate-ragas) puede consultar
 * su estado. Los jobs internos sin `rag_id` (p. ej. mcp-payout) no se
 * exponen al polling externo → 404.
 */
router.get('/:jobId', authorize(), async (req, res, next) => {
    try {
        const { jobId } = req.params;
        const job = await JobQueueService.getJobStatus(jobId);

        if (!job) {
            return res.status(404).json({
                message: 'Trabajo no encontrado.',
                data: null
            });
        }

        // T6: jobs internos (sin rag_id) no se exponen a polling externo
        if (!job.rag_id) {
            return res.status(404).json({
                message: 'Trabajo no encontrado.',
                data: null
            });
        }

        // T6: ownership — solo el creador del RAG puede consultar el job.
        // Si el RAG no existe o el job es de un RAG ajeno → 404 (no revela
        // existencia de jobs ajenos).
        const { data: rag, error: ragError } = await supabase
            .from('rag_nodes')
            .select('creator_id')
            .eq('id', job.rag_id)
            .maybeSingle();

        if (ragError || !rag || rag.creator_id !== req.user.id) {
            return res.status(404).json({
                message: 'Trabajo no encontrado.',
                data: null
            });
        }

        return res.status(200).json({
            message: 'Estado del trabajo obtenido.',
            data: {
                id: job.id,
                type: job.type,
                status: job.status,
                progress: job.progress,
                output: job.status === 'completed' ? job.output : null,
                error: job.status === 'failed' ? job.error : null,
                createdAt: job.created_at,
                startedAt: job.started_at,
                completedAt: job.completed_at
            }
        });
    } catch (error) {
        return next(error);
    }
});

module.exports = router;
