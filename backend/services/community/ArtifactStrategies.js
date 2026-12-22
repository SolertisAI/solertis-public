'use strict';

/**
 * @file ArtifactStrategies.js
 * @description Patrón Strategy (GoF) para artefactos comunitarios (Scripts vs Notebooks) (CU13):
 *   - `ScriptArtifactStrategy`: listados ligeros SIN columna `content`, consulta de votos
 *     filtrada por `rag_id` (evita truncamiento de 1,000 filas de PostgREST y fuga cross-RAG).
 *   - `NotebookArtifactStrategy`: listados ligeros SIN columna `content`, validación JSON `.ipynb`,
 *     sanitización anti-CRLF en `Content-Disposition` (`sanitizeDownloadFilename`) y soporte
 *     de URL firmada en Supabase Storage con fallback seguro.
 */

const defaultSupabase = require('../../lib/supabase');
const { isNotebook, extractNotebookMeta } = require('../../utils/notebookUtils');
const { sanitizeDownloadFilename } = require('../../lib/securityHelpers');

const DEFAULT_PAGE_LIMIT = 25;
const MAX_PAGE_LIMIT = 100;
const SIGNED_URL_TTL_SECONDS = 300;
const NOTEBOOKS_STORAGE_BUCKET = process.env.NOTEBOOKS_STORAGE_BUCKET || 'notebooks';

/**
 * Normaliza parámetros de paginación offset/limit acotados.
 * @param {{ limit?: number|string, offset?: number|string }} [options]
 * @returns {{ limit: number, offset: number }}
 */
function normalizePagination(options = {}) {
    const parsedLimit = parseInt(options.limit, 10);
    const parsedOffset = parseInt(options.offset, 10);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, MAX_PAGE_LIMIT)
        : DEFAULT_PAGE_LIMIT;
    const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0
        ? parsedOffset
        : 0;
    return { limit, offset };
}

/**
 * Interfaz base del patrón Strategy para artefactos comunitarios.
 */
class IArtifactContentStrategy {
    /**
     * @param {object} [deps]
     * @param {object} [deps.supabase]
     */
    constructor(deps = {}) {
        this.supabase = deps.supabase || defaultSupabase;
    }

    async listLightweight(_ragId, _pagination) {
        throw new Error('IArtifactContentStrategy.listLightweight() must be implemented');
    }

    validateAndPrepareUpload(_payload) {
        throw new Error('IArtifactContentStrategy.validateAndPrepareUpload() must be implemented');
    }

    async prepareSafeDownload(_ragId, _artifactId, _reqContext) {
        throw new Error('IArtifactContentStrategy.prepareSafeDownload() must be implemented');
    }
}

/**
 * Estrategia concreta para Scripts de código (`rag_scripts` no-notebook).
 */
class ScriptArtifactStrategy extends IArtifactContentStrategy {
    /**
     * Lista scripts de un RAG omitiendo la columna pesada `content`.
     * @param {string} ragId
     * @param {{ limit?: number, offset?: number }} [pagination]
     */
    async listLightweight(ragId, pagination = {}) {
        const { limit, offset } = normalizePagination(pagination);

        let query = this.supabase
            .from('rag_scripts')
            .select(`
                id,
                rag_id,
                title,
                votes,
                created_at,
                updated_at,
                users!rag_scripts_user_id_fkey (
                    id,
                    username,
                    avatar_seed,
                    avatar_style,
                    avatar_url
                )
            `)
            .eq('rag_id', ragId);

        if (typeof query.not === 'function') {
            query = query.not('title', 'ilike', '%.ipynb');
        }

        query = query.order('created_at', { ascending: false });

        if (typeof query.range === 'function') {
            query = query.range(offset, offset + limit - 1);
        }

        const { data, error } = await query;
        if (error) throw error;

        // Filtrado defensivo en caso de mocks que no apliquen `.not()` y eliminación garantizada de `content`
        const items = (data || [])
            .filter((row) => {
                if (typeof row.title === 'string' && row.title.toLowerCase().endsWith('.ipynb')) {
                    return false;
                }
                if (row.content && isNotebook(row.content)) {
                    return false;
                }
                return true;
            })
            .map(({ content: _omitted, ...lightweight }) => lightweight);

        return {
            items,
            pagination: {
                limit,
                offset,
                hasMore: items.length === limit,
            },
        };
    }

    /**
     * Valida y prepara el payload para insertar un nuevo script.
     * @param {{ title?: string, content?: string }} payload
     */
    validateAndPrepareUpload(payload = {}) {
        const { title, content } = payload;
        if (!title || !content) {
            const err = new Error('Title and content are required');
            err.statusCode = 400;
            throw err;
        }
        return { title, content };
    }

    /**
     * Obtiene el mapa `{ [scriptId]: true }` de votos del usuario filtrando por `rag_id`
     * mediante inner join sobre `rag_scripts`, evitando el truncamiento silencioso de
     * 1,000 filas de PostgREST y la fuga de votos de otros RAGs.
     *
     * @param {string} ragId
     * @param {string} userId
     * @returns {Promise<Record<string, boolean>>}
     */
    async getVoteStatuses(ragId, userId) {
        const { data: votes, error } = await this.supabase
            .from('script_votes')
            .select('script_id, rag_scripts!inner(rag_id)')
            .eq('user_id', userId)
            .eq('rag_scripts.rag_id', ragId);

        if (error) {
            // Fallback seguro cuando script_votes.script_id no tiene FK declarada hacia rag_scripts en PostgREST (PGRST200)
            if (error.code === 'PGRST200' || String(error.message || '').includes('relationship')) {
                const { data: scripts, error: scriptsErr } = await this.supabase
                    .from('rag_scripts')
                    .select('id')
                    .eq('rag_id', ragId);

                if (scriptsErr) throw scriptsErr;

                const scriptIds = (scripts || []).map((s) => s.id).filter(Boolean);
                if (scriptIds.length === 0) return {};

                const { data: scopedVotes, error: votesErr } = await this.supabase
                    .from('script_votes')
                    .select('script_id')
                    .eq('user_id', userId)
                    .in('script_id', scriptIds);

                if (votesErr) throw votesErr;

                const fallbackMap = {};
                for (const row of scopedVotes || []) {
                    fallbackMap[row.script_id] = true;
                }
                return fallbackMap;
            }
            throw error;
        }

        const votedMap = {};
        for (const row of votes || []) {
            votedMap[row.script_id] = true;
        }
        return votedMap;
    }

    /**
     * Prepara descarga segura de un script con nombre sanitizado anti-CRLF.
     * @param {string} ragId
     * @param {string} scriptId
     */
    async prepareSafeDownload(ragId, scriptId) {
        const { data: script, error } = await this.supabase
            .from('rag_scripts')
            .select('id, title, content')
            .eq('id', scriptId)
            .eq('rag_id', ragId)
            .single();

        if (error || !script) {
            const err = new Error('Script not found');
            err.statusCode = 404;
            throw err;
        }

        const safeFilename = sanitizeDownloadFilename(script.title, '.py');
        return {
            content: script.content,
            safeFilename,
            contentDisposition: `attachment; filename="${safeFilename}"`,
            contentType: 'text/plain; charset=utf-8',
        };
    }
}

/**
 * Estrategia concreta para Jupyter Notebooks (`.ipynb`) almacenados en `rag_scripts`
 * y opcionalmente en Supabase Storage.
 */
class NotebookArtifactStrategy extends IArtifactContentStrategy {
    /**
     * Sanitiza un nombre de archivo de notebook contra CRLF Injection (CWE-113)
     * y path traversal, garantizando extensión `.ipynb`.
     *
     * @param {string} rawTitle
     * @returns {string}
     */
    sanitizeFilename(rawTitle) {
        return sanitizeDownloadFilename(rawTitle, '.ipynb');
    }

    /**
     * Lista notebooks de un RAG omitiendo la columna pesada `content`.
     * @param {string} ragId
     * @param {{ limit?: number, offset?: number }} [pagination]
     */
    async listLightweight(ragId, pagination = {}) {
        const { limit, offset } = normalizePagination(pagination);

        let query = this.supabase
            .from('rag_scripts')
            .select(`
                id,
                rag_id,
                title,
                votes,
                created_at,
                users:users!rag_scripts_user_id_fkey (
                    id,
                    username,
                    avatar_seed,
                    avatar_style,
                    avatar_url
                )
            `)
            .eq('rag_id', ragId);

        if (typeof query.ilike === 'function') {
            query = query.ilike('title', '%.ipynb');
        }

        query = query.order('created_at', { ascending: false });

        if (typeof query.range === 'function') {
            query = query.range(offset, offset + limit - 1);
        }

        const { data: rows, error } = await query;
        if (error) throw error;

        const notebooks = (rows || []).filter((row) => {
            if (typeof row.title === 'string' && row.title.toLowerCase().endsWith('.ipynb')) {
                return true;
            }
            if (row.content) {
                return isNotebook(row.content);
            }
            return false;
        });

        const items = notebooks.map((nb) => {
            // Si el backend/mock entrega content, extraer metadatos pero NUNCA retornar content en el listado
            const meta = nb.content
                ? extractNotebookMeta(nb.content)
                : {
                    kernelName: nb.kernel_name || 'python3',
                    cellCount: nb.cell_count ?? 0,
                    lastRunAt: nb.last_run_at || null,
                };

            return {
                id: nb.id,
                rag_id: nb.rag_id,
                name: nb.title,
                kernel_name: meta.kernelName,
                cell_count: meta.cellCount,
                last_run_at: meta.lastRunAt,
                file_size: nb.file_size ?? (nb.content ? Buffer.byteLength(nb.content) : 0),
                votes: nb.votes ?? 0,
                created_at: nb.created_at,
                users: nb.users,
            };
        });

        return {
            items,
            pagination: {
                limit,
                offset,
                hasMore: items.length === limit,
            },
        };
    }

    /**
     * Valida el JSON `.ipynb` y prepara los datos de inserción.
     * @param {{ name?: string, content?: string|object, description?: string }} payload
     */
    validateAndPrepareUpload(payload = {}) {
        const { name, content, description } = payload;

        if (!name || !content) {
            const err = new Error('name and content (JSON string of .ipynb) are required');
            err.statusCode = 400;
            throw err;
        }

        let parsed;
        try {
            parsed = typeof content === 'string' ? JSON.parse(content) : content;
        } catch {
            const err = new Error('content is not valid JSON. Upload a valid .ipynb file.');
            err.statusCode = 400;
            throw err;
        }

        if (description) {
            if (!parsed.metadata) parsed.metadata = {};
            parsed.metadata.description = description;
        }

        return {
            title: name,
            content: JSON.stringify(parsed),
            parsed,
        };
    }

    /**
     * Formatea un notebook recién subido omitiendo `content` en la respuesta.
     * @param {object} inserted
     */
    formatUploadedNotebook(inserted) {
        const { kernelName, cellCount, lastRunAt } = extractNotebookMeta(inserted.content);
        return {
            id: inserted.id,
            rag_id: inserted.rag_id,
            name: inserted.title,
            kernel_name: kernelName,
            cell_count: cellCount,
            last_run_at: lastRunAt,
            file_size: Buffer.byteLength(inserted.content || ''),
            votes: inserted.votes ?? 0,
            created_at: inserted.created_at,
            users: inserted.users,
        };
    }

    /**
     * Prepara descarga segura de notebook:
     * - Si el registro posee `storage_path` y Supabase Storage está disponible, genera una
     *   URL firmada (TTL 300s) con nombre sanitizado anti-CRLF.
     * - Fallback seguro: construye URL hacia `/api/rags/:id/notebooks/:nid/file` usando
     *   `PUBLIC_API_URL` (si existe) para evitar envenenamiento vía header `Host`.
     *
     * @param {string} ragId
     * @param {string} notebookId
     * @param {{ protocol?: string, host?: string }} [reqContext={}]
     */
    async prepareSafeDownload(ragId, notebookId, reqContext = {}) {
        const { data: nb, error: fetchErr } = await this.supabase
            .from('rag_scripts')
            .select('title')
            .eq('id', notebookId)
            .eq('rag_id', ragId)
            .single();

        if (fetchErr || !nb) {
            const err = new Error('Notebook not found');
            err.statusCode = 404;
            throw err;
        }

        const safeFilename = this.sanitizeFilename(nb.title);
        const contentDisposition = `attachment; filename="${safeFilename}"`;

        // Soporte de URL firmada en Supabase Storage si existe `storage_path`
        if (nb.storage_path && this.supabase?.storage?.from) {
            try {
                const { data: signedData, error: signErr } = await this.supabase.storage
                    .from(NOTEBOOKS_STORAGE_BUCKET)
                    .createSignedUrl(nb.storage_path, SIGNED_URL_TTL_SECONDS, {
                        download: safeFilename,
                    });

                if (!signErr && signedData?.signedUrl) {
                    return {
                        url: signedData.signedUrl,
                        name: nb.title,
                        safeFilename,
                        contentDisposition,
                        expiresIn: SIGNED_URL_TTL_SECONDS,
                        source: 'signed_url',
                    };
                }
            } catch (_) {
                // Fallback seguro al endpoint de descarga directa
            }
        }

        const configuredBase = process.env.PUBLIC_API_URL
            ? process.env.PUBLIC_API_URL.replace(/\/+$/, '')
            : null;
        const baseUrl = configuredBase
            || (reqContext.host ? `${reqContext.protocol || 'https'}://${reqContext.host}` : '');

        const downloadUrl = `${baseUrl}/api/rags/${encodeURIComponent(ragId)}/notebooks/${encodeURIComponent(notebookId)}/file`;

        return {
            url: downloadUrl,
            name: nb.title,
            safeFilename,
            contentDisposition,
            expiresIn: SIGNED_URL_TTL_SECONDS,
            source: 'direct_endpoint',
        };
    }

    /**
     * Obtiene el contenido crudo del notebook con headers sanitizados anti-CRLF.
     * @param {string} ragId
     * @param {string} notebookId
     */
    async getRawFile(ragId, notebookId) {
        const { data: nb, error: fetchErr } = await this.supabase
            .from('rag_scripts')
            .select('content, title')
            .eq('id', notebookId)
            .eq('rag_id', ragId)
            .single();

        if (fetchErr || !nb) {
            const err = new Error('Notebook not found');
            err.statusCode = 404;
            throw err;
        }

        const safeFilename = this.sanitizeFilename(nb.title);
        return {
            content: nb.content,
            safeFilename,
            contentDisposition: `attachment; filename="${safeFilename}"`,
            contentType: 'application/json',
        };
    }
}

module.exports = {
    IArtifactContentStrategy,
    ScriptArtifactStrategy,
    NotebookArtifactStrategy,
    normalizePagination,
};
