'use strict';

/**
 * @file securityHelpers.js
 * @description Helpers transversales de seguridad (Fase 0.2 — P0 Security Patches):
 *   - Sanitización anti-PostgREST Filter Injection
 *   - Extracción opcional de identidad JWT para endpoints de lectura híbridos (público/privado)
 *   - Verificación de visibilidad / propiedad de Nodos RAG (anti-IDOR)
 *   - Sanitización de nombres de archivo en Content-Disposition (anti-CRLF / CWE-113)
 */

const supabase = require('./supabase');
const { extractJwtToken, getVerifiedUserWithCache } = require('./authHelpers');

/**
 * Sanitiza un término de búsqueda antes de interpolarlo en filtros `.or(...)`
 * con `ilike` de PostgREST.
 *
 * Elimina metacaracteres de control del parser lógico de PostgREST (`,`, `(`, `)`, `*`)
 * y escapa los comodines SQL LIKE (`\`, `%`, `_`) para evitar PostgREST Filter Injection.
 *
 * @param {string} rawQuery
 * @param {number} [maxLength=200]
 * @returns {string}
 */
function escapePostgrestFilter(rawQuery, maxLength = 200) {
    if (typeof rawQuery !== 'string') return '';
    return rawQuery
        .trim()
        .slice(0, maxLength)
        .replace(/[,()*]/g, '')
        .replace(/\\/g, '\\\\')
        .replace(/%/g, '\\%')
        .replace(/_/g, '\\_');
}

/**
 * Extrae opcionalmente el `userId` de una request Express.
 * Si `req.user` ya fue adjuntado por `authorize()`, lo usa directamente.
 * En caso contrario, intenta validar `Authorization: Bearer <jwt>` contra Supabase Auth
 * sin lanzar error si el token falta o es inválido.
 *
 * @param {import('express').Request} req
 * @returns {Promise<string|null>}
 */
async function extractOptionalUserId(req) {
    const existingId = req?.user?.id || req?.user?.sub;
    if (existingId) return existingId;

    try {
        const token = extractJwtToken(req);
        if (!token || !supabase?.auth?.getUser) return null;

        const { data, error } = await getVerifiedUserWithCache(
            token,
            (t) => supabase.auth.getUser(t)
        );
        if (error || !data?.user?.id) return null;
        return data.user.id;
    } catch (_) {
        return null;
    }
}

/**
 * Verifica que un Nodo RAG exista y sea accesible por `requesterUserId`:
 *   - `visibility === 'public'` OR `creator_id === requesterUserId`.
 *
 * @param {string} ragId
 * @param {string|null} requesterUserId
 * @returns {Promise<{ allowed: boolean, status?: number, message?: string, rag?: object }>}
 */
async function assertRagVisibility(ragId, requesterUserId) {
    if (!ragId) {
        return { allowed: false, status: 400, message: 'ID de RAG requerido.' };
    }

    const { data: rag, error } = await supabase
        .from('rag_nodes')
        .select('id, visibility, creator_id')
        .eq('id', ragId)
        .single();

    if (error || !rag) {
        return { allowed: false, status: 404, message: 'RAG Node no encontrado.' };
    }

    if (rag.visibility === 'public' || (requesterUserId && rag.creator_id === requesterUserId)) {
        return { allowed: true, rag };
    }

    return {
        allowed: false,
        status: 403,
        message: 'No tienes acceso a este RAG Node privado.',
    };
}

/**
 * Sanitiza un nombre de archivo para usarlo de forma segura en el header
 * HTTP `Content-Disposition: attachment; filename="..."` (cierra CWE-113 CRLF Injection
 * y path traversal).
 *
 * @param {string} rawTitle
 * @param {string} [defaultExt='.ipynb']
 * @returns {string}
 */
function sanitizeDownloadFilename(rawTitle, defaultExt = '.ipynb') {
    const raw = typeof rawTitle === 'string' ? rawTitle : '';

    // 1. Eliminar CR/LF, comillas, punto y coma, caracteres de control y separadores de ruta
    let cleaned = raw
        .replace(/[\r\n\x00-\x1f\x7f"';\\/]+/g, '_')
        .replace(/\.\.+/g, '.')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[._-]+|[._-]+$/g, '')
        .slice(0, 100);

    if (!cleaned) {
        cleaned = 'notebook';
    }

    if (defaultExt && !cleaned.toLowerCase().endsWith(defaultExt.toLowerCase())) {
        cleaned = `${cleaned}${defaultExt}`;
    }

    return cleaned;
}

module.exports = {
    escapePostgrestFilter,
    extractOptionalUserId,
    assertRagVisibility,
    sanitizeDownloadFilename,
};
