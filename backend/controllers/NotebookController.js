"use strict";

/**
 * @file NotebookController.js
 * @description Adaptador HTTP delgado para Jupyter Notebooks comunitarios (CU13).
 * Delega visibilidad anti-IDOR, listados ligeros sin `content`, sanitización anti-CRLF
 * y URL firmada / descarga segura a `control_GestionarComunidadRAG`.
 */

const controlGestionarComunidadRAG = require('../controls/control_GestionarComunidadRAG');
const { extractOptionalUserId } = require('../lib/securityHelpers');

function handleControlError(error, res, next) {
    if (error && error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
        return res.status(error.statusCode).json({ message: error.message });
    }
    return next(error);
}

class NotebookController {
    /**
     * GET /api/rags/:id/notebooks?limit=25&offset=0
     * List notebooks for a RAG node (lightweight, omitting `content`).
     */
    static async getNotebooks(req, res, next) {
        try {
            const { id: ragId } = req.params;
            const requesterId = await extractOptionalUserId(req);
            const { limit, offset } = req.query || {};

            const { items, pagination } = await controlGestionarComunidadRAG.listarArtefactosPaginados(
                ragId,
                'notebook',
                requesterId,
                { limit, offset }
            );

            return res.status(200).json({
                message: "Notebooks retrieved successfully",
                data: items,
                pagination,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * POST /api/rags/:id/notebooks
     * Upload a Jupyter Notebook (.ipynb) for a RAG node.
     */
    static async uploadNotebook(req, res, next) {
        try {
            const { id: ragId } = req.params;
            const userId = req.user.id;
            const { name, content, description } = req.body;

            const formatted = await controlGestionarComunidadRAG.crearArtefacto(
                ragId,
                'notebook',
                userId,
                { name, content, description }
            );

            return res.status(201).json({
                message: "Notebook uploaded successfully",
                data: formatted,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * GET /api/rags/:id/notebooks/:nid/download
     * Returns signed download URL (Supabase Storage) or safe direct endpoint URL.
     */
    static async downloadNotebook(req, res, next) {
        try {
            const { id: ragId, nid } = req.params;
            const requesterId = await extractOptionalUserId(req);

            const downloadPayload = await controlGestionarComunidadRAG.descargarNotebookSeguro(
                ragId,
                nid,
                requesterId,
                {
                    protocol: req.protocol,
                    host: req.get('host'),
                }
            );

            return res.status(200).json({
                message: "Signed URL generated",
                data: {
                    url: downloadPayload.url,
                    name: downloadPayload.name,
                    safeFilename: downloadPayload.safeFilename,
                },
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * GET /api/rags/:id/notebooks/:nid/file
     * Serves the raw .ipynb file content with anti-CRLF sanitized Content-Disposition.
     */
    static async getNotebookFile(req, res, next) {
        try {
            const { id: ragId, nid } = req.params;
            const requesterId = await extractOptionalUserId(req);

            const filePayload = await controlGestionarComunidadRAG.obtenerArchivoNotebookSeguro(
                ragId,
                nid,
                requesterId
            );

            res.setHeader("Content-Type", filePayload.contentType);
            res.setHeader("Content-Disposition", filePayload.contentDisposition);
            return res.send(filePayload.content);
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * DELETE /api/rags/:id/notebooks/:nid
     * Delete a notebook (uploader or RAG owner only) and clean up orphan script_votes.
     */
    static async deleteNotebook(req, res, next) {
        try {
            const { id: ragId, nid } = req.params;
            const userId = req.user.id;

            await controlGestionarComunidadRAG.eliminarArtefacto(ragId, nid, 'notebook', userId);
            return res.status(200).json({ message: "Notebook deleted successfully" });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }
}

module.exports = NotebookController;
