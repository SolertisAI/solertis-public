'use strict';

/**
 * @file CommunityVoteCommands.js
 * @description Patrón Command (GoF) para reacciones atómicas de Comunidad RAG (CU13):
 *   - `ToggleStarCommand`           → RPC `atomic_toggle_star(p_rag_id, p_user_id)`
 *   - `ToggleForkLikeCommand`       → RPC `atomic_toggle_fork_like(p_rag_id, p_user_id)`
 *   - `ToggleScriptVoteCommand`     → INSERT-first + RPCs `increment_script_votes` / `decrement_script_votes`
 *   - `ToggleDiscussionVoteCommand` → Toggle seguro con validación de existencia (sin null-pointer crash)
 *
 * Todas las invocaciones `supabase.rpc(...)` desestructuran `{ data, error }` y validan `if (error)`.
 */

const defaultSupabase = require('../../lib/supabase');

/**
 * Mapea errores provenientes de RPCs SQL a errores con `statusCode` HTTP apropiado.
 * @param {object} error
 * @param {string} context
 * @returns {Error}
 */
function mapRpcError(error, context) {
    const msg = error?.message || `Error en ${context}`;
    const err = new Error(msg);
    if (
        msg.includes('RAG_NOT_FOUND') ||
        msg.includes('FORK_NOT_FOUND') ||
        msg.includes('DISCUSSION_NOT_FOUND')
    ) {
        err.statusCode = 404;
    } else if (msg.includes('INVALID_PARAMS')) {
        err.statusCode = 400;
    } else {
        err.statusCode = error?.statusCode || 500;
    }
    if (error?.code) err.code = error.code;
    return err;
}

/**
 * Interfaz base del patrón Command para reacciones comunitarias.
 */
class IToggleReactionCommand {
    /**
     * @param {object} [deps]
     * @param {object} [deps.supabase]
     */
    constructor(deps = {}) {
        this.supabase = deps.supabase || defaultSupabase;
    }

    /**
     * @param {string} _ragId
     * @param {string} _targetId
     * @param {string} _userId
     * @returns {Promise<{ active: boolean, count: number }>}
     */
    async execute(_ragId, _targetId, _userId) {
        throw new Error('IToggleReactionCommand.execute() must be implemented by subclass');
    }
}

/**
 * Toggle atómico de estrella sobre un nodo RAG.
 * Invoca la RPC `atomic_toggle_star(p_rag_id text, p_user_id text)`.
 */
class ToggleStarCommand extends IToggleReactionCommand {
    async execute(ragId, _targetId, userId) {
        const { data, error } = await this.supabase.rpc('atomic_toggle_star', {
            p_rag_id: ragId,
            p_user_id: String(userId),
        });

        if (error) {
            throw mapRpcError(error, 'atomic_toggle_star');
        }

        const starred = Boolean(data?.starred ?? data?.active ?? false);
        const stars = Number(data?.stars ?? data?.count ?? 0);

        return {
            active: starred,
            starred,
            count: stars,
            stars,
        };
    }
}

/**
 * Toggle atómico de like sobre un fork de RAG.
 * Invoca la RPC `atomic_toggle_fork_like(p_rag_id text, p_user_id uuid)`
 * donde `p_rag_id` corresponde al ID del nodo fork en `rag_nodes`.
 */
class ToggleForkLikeCommand extends IToggleReactionCommand {
    async execute(ragId, targetId, userId) {
        const forkId = targetId || ragId;
        const { data, error } = await this.supabase.rpc('atomic_toggle_fork_like', {
            p_rag_id: forkId,
            p_user_id: userId,
        });

        if (error) {
            throw mapRpcError(error, 'atomic_toggle_fork_like');
        }

        const liked = Boolean(data?.liked ?? data?.active ?? false);
        const likes = Number(data?.likes ?? data?.count ?? 0);

        return {
            active: liked,
            liked,
            count: likes,
            likes,
        };
    }
}

/**
 * Toggle de voto sobre un script o notebook en `rag_scripts`.
 * Usa patrón INSERT-first sobre `script_votes` (constraint UNIQUE) + RPCs
 * `increment_script_votes` / `decrement_script_votes` con verificación explícita `{ data, error }`.
 */
class ToggleScriptVoteCommand extends IToggleReactionCommand {
    async execute(ragId, scriptId, userId) {
        // Verificar existencia y pertenencia del script al RAG
        const { data: script, error: fetchErr } = await this.supabase
            .from('rag_scripts')
            .select('id')
            .eq('id', scriptId)
            .eq('rag_id', ragId)
            .single();

        if (fetchErr || !script) {
            const err = new Error('Script/notebook not found');
            err.statusCode = 404;
            throw err;
        }

        // Intentar INSERT atómico (UNIQUE constraint detecta voto previo con código 23505)
        const { error: insertError } = await this.supabase
            .from('script_votes')
            .insert({ script_id: scriptId, user_id: userId });

        if (!insertError) {
            const { data: newVotes, error: rpcError } = await this.supabase.rpc(
                'increment_script_votes',
                { p_script_id: scriptId }
            );
            if (rpcError) {
                throw mapRpcError(rpcError, 'increment_script_votes');
            }

            const count = Number(newVotes ?? 0);
            return {
                active: true,
                voted: true,
                count,
                votes: count,
                message: 'Voto agregado',
            };
        }

        if (insertError.code === '23505') {
            const { error: deleteError } = await this.supabase
                .from('script_votes')
                .delete()
                .eq('script_id', scriptId)
                .eq('user_id', userId);

            if (deleteError) throw deleteError;

            const { data: newVotes, error: rpcError } = await this.supabase.rpc(
                'decrement_script_votes',
                { p_script_id: scriptId }
            );
            if (rpcError) {
                throw mapRpcError(rpcError, 'decrement_script_votes');
            }

            const count = Number(newVotes ?? 0);
            return {
                active: false,
                voted: false,
                count,
                votes: count,
                message: 'Voto removido',
            };
        }

        throw insertError;
    }
}

/**
 * Toggle de voto en una discusión (`discussions` + `discussion_votes`).
 * Valida existencia de la discusión antes de mutar (elimina crash TypeError)
 * y maneja colisión UNIQUE (23505) de forma segura.
 */
class ToggleDiscussionVoteCommand extends IToggleReactionCommand {
    async execute(_ragId, discussionId, userId) {
        const { data: disc, error: discErr } = await this.supabase
            .from('discussions')
            .select('id, rag_id, votes')
            .eq('id', discussionId)
            .single();

        if (discErr || !disc) {
            const err = new Error('Discusión no encontrada');
            err.statusCode = 404;
            throw err;
        }

        const { data: existingVote, error: checkErr } = await this.supabase
            .from('discussion_votes')
            .select('id')
            .eq('discussion_id', discussionId)
            .eq('user_id', userId)
            .maybeSingle();

        if (checkErr) throw checkErr;

        if (existingVote) {
            const { error: delErr } = await this.supabase
                .from('discussion_votes')
                .delete()
                .eq('id', existingVote.id);
            if (delErr) throw delErr;

            const resultVotes = Math.max((disc.votes || 0) - 1, 0);
            const { error: updErr } = await this.supabase
                .from('discussions')
                .update({ votes: resultVotes })
                .eq('id', discussionId);
            if (updErr) throw updErr;

            return {
                active: false,
                voted: false,
                count: resultVotes,
                votes: resultVotes,
                message: 'Voto removido',
            };
        }

        const { error: insErr } = await this.supabase
            .from('discussion_votes')
            .insert({ discussion_id: discussionId, user_id: userId });

        if (insErr) {
            // Race condition: otro request concurrente ya insertó el voto -> deshacer voto
            if (insErr.code === '23505') {
                const { error: delErr } = await this.supabase
                    .from('discussion_votes')
                    .delete()
                    .eq('discussion_id', discussionId)
                    .eq('user_id', userId);
                if (delErr) throw delErr;

                const resultVotes = Math.max((disc.votes || 0) - 1, 0);
                const { error: updErr } = await this.supabase
                    .from('discussions')
                    .update({ votes: resultVotes })
                    .eq('id', discussionId);
                if (updErr) throw updErr;

                return {
                    active: false,
                    voted: false,
                    count: resultVotes,
                    votes: resultVotes,
                    message: 'Voto removido',
                };
            }
            throw insErr;
        }

        const resultVotes = (disc.votes || 0) + 1;
        const { error: updErr } = await this.supabase
            .from('discussions')
            .update({ votes: resultVotes })
            .eq('id', discussionId);
        if (updErr) throw updErr;

        return {
            active: true,
            voted: true,
            count: resultVotes,
            votes: resultVotes,
            message: 'Voto agregado',
        };
    }
}

module.exports = {
    IToggleReactionCommand,
    ToggleStarCommand,
    ToggleForkLikeCommand,
    ToggleScriptVoteCommand,
    ToggleDiscussionVoteCommand,
};
