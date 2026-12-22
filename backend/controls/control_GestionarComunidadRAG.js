'use strict';

/**
 * @file control_GestionarComunidadRAG.js
 * @description Controlador BCE de Fabricación Pura (CU13 — Gestionar Comunidad RAG)
 *   estructurado como Fachada (GoF Facade). Orquesta:
 *   - Protection Proxy (`RagVisibilityAccessProxy`) anti-IDOR en todas las lecturas/escrituras
 *   - Command (`ToggleStarCommand`, `ToggleForkLikeCommand`, `ToggleScriptVoteCommand`, `ToggleDiscussionVoteCommand`)
 *   - Strategy (`ScriptArtifactStrategy`, `NotebookArtifactStrategy`)
 *   - RPC atómica `atomic_add_discussion_reply(p_discussion_id, p_user_id, p_content)`
 *   - Paginación acotada (`.range(...)`) en discusiones, comentarios, scripts y notebooks
 */

const defaultSupabase = require('../lib/supabase');
const defaultBadgeService = require('../services/BadgeService');
const { RagVisibilityAccessProxy } = require('../proxies/RagVisibilityAccessProxy');
const {
    ToggleStarCommand,
    ToggleForkLikeCommand,
    ToggleScriptVoteCommand,
    ToggleDiscussionVoteCommand,
} = require('../services/community/CommunityVoteCommands');
const {
    ScriptArtifactStrategy,
    NotebookArtifactStrategy,
    normalizePagination,
} = require('../services/community/ArtifactStrategies');
const {
    RagStar,
    ForkLike,
    Discussion,
    DiscussionReply,
    RagScript,
    ScriptVote,
} = require('../domain/DomainEntities');

class ControlGestionarComunidadRAG {
    /**
     * @param {object} [deps]
     * @param {object} [deps.supabase]
     * @param {object} [deps.badgeService]
     * @param {RagVisibilityAccessProxy} [deps.visibilityProxy]
     * @param {Map<string, object>} [deps.reactionCommands]
     * @param {Map<string, object>} [deps.artifactStrategies]
     */
    constructor(deps = {}) {
        this.supabase = deps.supabase || defaultSupabase;
        this.badgeService = deps.badgeService || defaultBadgeService;
        this.visibilityProxy = deps.visibilityProxy || new RagVisibilityAccessProxy({
            supabase: this.supabase,
            auditLogService: deps.auditLogService,
            logger: deps.logger,
        });

        this.reactionCommands = deps.reactionCommands || new Map([
            ['star', new ToggleStarCommand({ supabase: this.supabase })],
            ['fork_like', new ToggleForkLikeCommand({ supabase: this.supabase })],
            ['script_vote', new ToggleScriptVoteCommand({ supabase: this.supabase })],
            ['discussion_vote', new ToggleDiscussionVoteCommand({ supabase: this.supabase })],
        ]);

        const scriptStrategy = deps.scriptStrategy || new ScriptArtifactStrategy({ supabase: this.supabase });
        const notebookStrategy = deps.notebookStrategy || new NotebookArtifactStrategy({ supabase: this.supabase });

        this.artifactStrategies = deps.artifactStrategies || new Map([
            ['script', scriptStrategy],
            ['notebook', notebookStrategy],
        ]);
    }

    // ─── Reacciones Atómicas (Command + Protection Proxy) ───────────────────

    /**
     * Ejecuta un comando de reacción atómica previa validación de visibilidad anti-IDOR.
     *
     * @param {string|null} ragId
     * @param {string} targetId
     * @param {'star'|'fork_like'|'script_vote'|'discussion_vote'} reactionType
     * @param {string} userId
     * @param {object} [auditCtx={}]
     */
    async ejecutarToggleReaccion(ragId, targetId, reactionType, userId, auditCtx = {}) {
        const command = this.reactionCommands.get(reactionType);
        if (!command) {
            const err = new Error(`Tipo de reacción no soportado: ${reactionType}`);
            err.statusCode = 400;
            throw err;
        }

        let effectiveRagId = ragId;

        // Para votos en discusiones, resolver el rag_id desde la discusión si no se pasó explícitamente
        if (reactionType === 'discussion_vote' && !effectiveRagId) {
            const disc = await Discussion.findRagIdById(targetId, { supabase: this.supabase });

            if (!disc) {
                const err = new Error('Discusión no encontrada');
                err.statusCode = 404;
                throw err;
            }
            effectiveRagId = disc.rag_id;
        }

        await this.visibilityProxy.assertCanInteract(effectiveRagId, userId, {
            ...auditCtx,
            action: `toggle_${reactionType}`,
        });

        return command.execute(effectiveRagId, targetId, userId);
    }

    /**
     * Consulta el estado de estrella de un usuario sobre un nodo RAG.
     * @param {string} ragId
     * @param {string} userId
     */
    async obtenerEstadoEstrella(ragId, userId) {
        await this.visibilityProxy.assertCanRead(ragId, userId, { action: 'read_star_status' });
        return RagStar.getStatus(ragId, userId, { supabase: this.supabase });
    }

    /**
     * Consulta el estado de like de un usuario sobre un fork de RAG.
     * @param {string} ragId
     * @param {string} forkId
     * @param {string|null} userId
     */
    async obtenerEstadoLikeFork(ragId, forkId, userId = null) {
        await this.visibilityProxy.assertCanRead(ragId, userId, { action: 'read_fork_like_status' });
        return ForkLike.getStatus(forkId, userId, { supabase: this.supabase });
    }

    // ─── Discusiones y Respuestas Atómicas ──────────────────────────────────

    /**
     * Lista discusiones de un nodo RAG con paginación `.range(offset, offset + limit - 1)`.
     * @param {string} ragId
     * @param {string|null} requesterUserId
     * @param {{ limit?: number, offset?: number }} [pagination={}]
     */
    async listarDiscusionesPaginadas(ragId, requesterUserId = null, pagination = {}) {
        await this.visibilityProxy.assertCanRead(ragId, requesterUserId, { action: 'list_discussions' });

        const { limit, offset } = normalizePagination(pagination);
        const items = await Discussion.listPaginated(ragId, { limit, offset }, { supabase: this.supabase });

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
     * Crea una nueva discusión en un nodo RAG accesible.
     * @param {string} ragId
     * @param {string} userId
     * @param {{ title?: string, description?: string, tags?: string[] }} payload
     */
    async crearDiscusion(ragId, userId, payload = {}) {
        const { title, description, tags } = payload;
        if (!title) {
            const err = new Error('El título es obligatorio');
            err.statusCode = 400;
            throw err;
        }

        await this.visibilityProxy.assertCanInteract(ragId, userId, { action: 'create_discussion' });

        const data = await Discussion.create(
            {
                rag_id: ragId,
                user_id: userId,
                title,
                description: description || '',
                tags: tags || [],
                status: 'active',
            },
            { supabase: this.supabase }
        );

        await this.badgeService.awardBadge(userId, 'FIRST_DISCUSSION');
        return data;
    }

    /**
     * Obtiene el detalle de una discusión y sus comentarios paginados.
     * @param {string} discussionId
     * @param {string|null} requesterUserId
     * @param {{ limit?: number, offset?: number }} [pagination={}]
     */
    async obtenerDetalleDiscusion(discussionId, requesterUserId = null, pagination = {}) {
        const discussion = await Discussion.findById(discussionId, { supabase: this.supabase });

        if (!discussion) {
            const err = new Error('Discusión no encontrada');
            err.statusCode = 404;
            throw err;
        }

        await this.visibilityProxy.assertCanRead(discussion.rag_id, requesterUserId, {
            action: 'read_discussion_detail',
        });

        const { limit, offset } = normalizePagination(pagination);
        const items = await DiscussionReply.listPaginated(
            discussionId,
            { limit, offset },
            { supabase: this.supabase }
        );

        return {
            discussion,
            comments: items,
            pagination: {
                limit,
                offset,
                hasMore: items.length === limit,
            },
        };
    }

    /**
     * Agrega una respuesta a una discusión de forma atómica usando la RPC
     * `atomic_add_discussion_reply(p_discussion_id, p_user_id, p_content)`
     * previa verificación anti-IDOR sobre el RAG padre.
     *
     * @param {string} discussionId
     * @param {string} userId
     * @param {string} content
     */
    async crearRespuestaDiscusion(discussionId, userId, content) {
        if (!content || (typeof content === 'string' && content.trim() === '')) {
            const err = new Error('El contenido del comentario no puede estar vacío');
            err.statusCode = 400;
            throw err;
        }

        const disc = await Discussion.findRagIdById(discussionId, { supabase: this.supabase });

        if (!disc) {
            const err = new Error('Discusión no encontrada');
            err.statusCode = 404;
            throw err;
        }

        await this.visibilityProxy.assertCanInteract(disc.rag_id, userId, {
            action: 'add_discussion_reply',
        });

        return DiscussionReply.atomicAddReply(discussionId, userId, content, { supabase: this.supabase });
    }

    // ─── Artefactos: Scripts & Notebooks (Strategy + Protection Proxy) ──────

    /**
     * Lista artefactos (scripts o notebooks) sin la columna `content` con paginación.
     * @param {string} ragId
     * @param {'script'|'notebook'} artifactType
     * @param {string|null} requesterUserId
     * @param {{ limit?: number, offset?: number }} [pagination={}]
     */
    async listarArtefactosPaginados(ragId, artifactType, requesterUserId = null, pagination = {}) {
        const strategy = this.artifactStrategies.get(artifactType);
        if (!strategy) {
            const err = new Error(`Tipo de artefacto no soportado: ${artifactType}`);
            err.statusCode = 400;
            throw err;
        }

        await this.visibilityProxy.assertCanRead(ragId, requesterUserId, {
            action: `list_${artifactType}s`,
        });

        return strategy.listLightweight(ragId, pagination);
    }

    /**
     * Crea/sube un script o notebook validando con su estrategia correspondiente.
     * @param {string} ragId
     * @param {'script'|'notebook'} artifactType
     * @param {string} userId
     * @param {object} payload
     */
    async crearArtefacto(ragId, artifactType, userId, payload) {
        const strategy = this.artifactStrategies.get(artifactType);
        if (!strategy) {
            const err = new Error(`Tipo de artefacto no soportado: ${artifactType}`);
            err.statusCode = 400;
            throw err;
        }

        // Validar payload antes de consultar BD (400 rápido)
        const prepared = strategy.validateAndPrepareUpload(payload);

        await this.visibilityProxy.assertCanInteract(ragId, userId, {
            action: `create_${artifactType}`,
        });

        const selectCols = artifactType === 'notebook'
            ? `id, rag_id, title, content, created_at, users:users!rag_scripts_user_id_fkey (id, username, avatar_seed, avatar_style, avatar_url)`
            : `*, users!rag_scripts_user_id_fkey (id, username, avatar_seed, avatar_style, avatar_url)`;

        const data = await RagScript.create(
            {
                rag_id: ragId,
                user_id: userId,
                title: prepared.title,
                content: prepared.content,
            },
            selectCols,
            { supabase: this.supabase }
        );

        if (artifactType === 'script') {
            await this.badgeService.awardBadge(userId, 'FIRST_CODE');
            return data;
        }

        return strategy.formatUploadedNotebook(data);
    }

    /**
     * Genera payload de descarga segura de notebook (URL firmada o endpoint directo).
     * @param {string} ragId
     * @param {string} notebookId
     * @param {string|null} requesterUserId
     * @param {{ protocol?: string, host?: string }} [reqContext={}]
     */
    async descargarNotebookSeguro(ragId, notebookId, requesterUserId = null, reqContext = {}) {
        await this.visibilityProxy.assertCanRead(ragId, requesterUserId, {
            action: 'download_notebook',
        });

        const strategy = this.artifactStrategies.get('notebook');
        return strategy.prepareSafeDownload(ragId, notebookId, reqContext);
    }

    /**
     * Obtiene el archivo crudo `.ipynb` con headers sanitizados anti-CRLF.
     * @param {string} ragId
     * @param {string} notebookId
     * @param {string|null} requesterUserId
     */
    async obtenerArchivoNotebookSeguro(ragId, notebookId, requesterUserId = null) {
        await this.visibilityProxy.assertCanRead(ragId, requesterUserId, {
            action: 'get_notebook_file',
        });

        const strategy = this.artifactStrategies.get('notebook');
        return strategy.getRawFile(ragId, notebookId);
    }

    /**
     * Elimina un script o notebook validando visibilidad y propiedad (uploader o dueño del RAG),
     * limpiando votos asociados en `script_votes` para evitar huérfanos.
     *
     * @param {string} ragId
     * @param {string} artifactId
     * @param {'script'|'notebook'} artifactType
     * @param {string} userId
     */
    async eliminarArtefacto(ragId, artifactId, artifactType, userId) {
        const label = artifactType === 'notebook' ? 'notebook' : 'script';

        const artifact = await RagScript.findByIdAndRag(artifactId, ragId, { supabase: this.supabase });

        if (!artifact) {
            // Verificar primero visibilidad del RAG para no filtrar existencia en RAGs privados
            await this.visibilityProxy.assertCanInteract(ragId, userId, { action: `delete_${label}` });
            const err = new Error(label === 'notebook' ? 'Notebook not found' : 'Script not found');
            err.statusCode = 404;
            throw err;
        }

        await this.visibilityProxy.assertCanDeleteArtifact(ragId, artifact, userId, label);

        // Limpiar votos huérfanos (tanto para scripts como para notebooks)
        await ScriptVote.deleteByScriptId(artifactId, { supabase: this.supabase });
        await RagScript.deleteById(artifactId, { supabase: this.supabase });

        return { deleted: true };
    }

    /**
     * Obtiene el mapa de votos de scripts del usuario filtrado por `rag_id`.
     * @param {string} ragId
     * @param {string} userId
     */
    async obtenerEstadoVotosPorRag(ragId, userId) {
        await this.visibilityProxy.assertCanInteract(ragId, userId, { action: 'get_script_votes' });

        const strategy = this.artifactStrategies.get('script');
        return strategy.getVoteStatuses(ragId, userId);
    }

    /**
     * Obtiene el detalle (incluyendo `content`) de un script específico en solo lectura,
     * protegido por `RagVisibilityAccessProxy.assertCanRead` (anti-IDOR).
     *
     * @param {string} ragId
     * @param {string} scriptId
     * @param {string|null} requestingUserId
     * @returns {Promise<object>}
     */
    async obtenerScriptDetalle(ragId, scriptId, requestingUserId = null) {
        await this.visibilityProxy.assertCanRead(ragId, requestingUserId, { action: 'read_script_detail' });

        const script = await RagScript.findByIdAndRag(scriptId, ragId, {
            supabase: this.supabase,
            fields: 'id, rag_id, title, content, votes, created_at, updated_at, users:users!rag_scripts_user_id_fkey (id, username, avatar_seed, avatar_style, avatar_url)',
        });

        if (!script) {
            const err = new Error('Script not found');
            err.statusCode = 404;
            throw err;
        }

        return script;
    }
}

const controlGestionarComunidadRAG = new ControlGestionarComunidadRAG();

module.exports = controlGestionarComunidadRAG;
module.exports.ControlGestionarComunidadRAG = ControlGestionarComunidadRAG;
module.exports.control_GestionarComunidadRAG = controlGestionarComunidadRAG;
